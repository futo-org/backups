use std::any::{Any, TypeId};
use std::cell::RefCell;
use std::collections::HashSet;
use std::rc::Rc;
use std::sync::{Arc, OnceLock};

use js_compat::{JsObject, JsValue, Origin};

use crate::model::{lenient, mismatch, tagged, untag, within};
use crate::{
    AbortSignal, AsyncIter, BoxFuture, Callback, Ctx, Error, ForeignRef, FromJs, Handle, HttpBody, Promise, Result,
    SyncCallback, ToJs,
};

#[derive(Clone, Copy, Debug)]
pub enum Target {
    Object(u32),
    Class(&'static str),
    Function(u32),
    Missing,
}

pub trait Host {
    fn ctx(&self) -> Ctx;
    fn is_overridden(&self, reference: u32, member: &'static str) -> bool;
    fn is_class_overridden(&self, class: &'static str, member: &'static str, is_static: bool) -> bool;
    fn call(&self, target: Target, member: &str, arguments: Vec<JsValue>) -> Result<JsValue>;
    fn call_async(&self, target: Target, member: &str, arguments: Vec<JsValue>) -> BoxFuture<'static, Result<JsValue>>;
    fn read(&self, target: Target, property: &str) -> Result<JsValue>;
    fn write(&self, target: Target, property: &str, value: JsValue) -> Result<()>;
    fn instance(&self, reference: u32) -> Option<Rc<dyn Any>>;
    fn adopt(&self, class: &'static str, instance: Rc<dyn Any>) -> u32;
    fn expand(&self, reference: u32) -> JsValue;
    fn export_function(&self, function: ExportedFunction) -> u32;
    fn export_stream(&self, stream: AsyncIter<JsValue>) -> u32;
    fn import_stream(&self, reference: u32) -> AsyncIter<JsValue>;
    fn export_signal(&self, signal: &AbortSignal) -> u32;
    fn import_signal(&self, reference: u32) -> AbortSignal;
    fn notify_abort(&self, reference: u32, reason: &Error);
    fn make(&self, kind: TypeId, value: JsValue) -> Result<Box<dyn Any>>;
    fn export(&self, kind: TypeId, value: &dyn Any) -> Result<JsValue>;
}

pub enum ExportedFunction {
    Async(Rc<dyn Fn(Vec<JsValue>) -> BoxFuture<'static, Result<JsValue>>>),
    Sync(Rc<dyn Fn(Vec<JsValue>) -> Result<JsValue>>),
}

thread_local! {
    static HOST: RefCell<Option<Rc<dyn Host>>> = const { RefCell::new(None) };
    static CLASS_NAMES: RefCell<HashSet<&'static str>> = RefCell::new(HashSet::new());
}

pub struct Entered(Option<Rc<dyn Host>>);

impl Drop for Entered {
    fn drop(&mut self) {
        HOST.set(self.0.take());
    }
}

pub fn enter(host: Rc<dyn Host>) -> Entered {
    Entered(HOST.replace(Some(host)))
}

pub fn active() -> bool {
    HOST.with_borrow(Option::is_some)
}

fn host() -> Option<Rc<dyn Host>> {
    HOST.with_borrow(Clone::clone)
}

fn required_host() -> Rc<dyn Host> {
    host().expect("JavaScript is only reachable from tasks started with ctx.spawn or by a bridged call")
}

pub fn ctx() -> Ctx {
    required_host().ctx()
}

#[derive(Clone, Copy, Debug)]
enum Origins {
    Reference(u32),
    Missing,
}

#[derive(Clone, Debug, Default)]
pub struct Link(Arc<OnceLock<Origins>>);

impl Link {
    pub fn to_reference(reference: u32) -> Self {
        Self(Arc::new(OnceLock::from(Origins::Reference(reference))))
    }

    pub fn missing() -> Self {
        Self(Arc::new(OnceLock::from(Origins::Missing)))
    }

    pub fn attach(&self, reference: u32) {
        let _ = self.0.set(Origins::Reference(reference));
    }

    pub fn reference(&self) -> Option<u32> {
        match self.0.get() {
            Some(Origins::Reference(reference)) => Some(*reference),
            _ => None,
        }
    }

    fn export(&self, create: impl FnOnce() -> u32) -> JsValue {
        let exported = self.reference().unwrap_or_else(|| {
            let created = create();
            self.attach(created);
            created
        });
        reference(exported)
    }
}

pub trait Component: Clone + Send + Sync + 'static {
    const CLASS: &'static str;
    type State: Send + Sync + 'static;

    fn handle(&self) -> &Handle<Self::State>;
    fn from_handle(handle: Handle<Self::State>) -> Self;
}

pub trait Registered {
    const INFO: ClassInfo;
}

pub type Construct = fn(Vec<JsValue>) -> Result<Rc<dyn Any>>;

#[derive(Clone, Copy)]
pub struct ClassInfo {
    pub name: &'static str,
    pub dependencies: &'static [&'static str],
    pub construct: Option<Construct>,
    pub attach: fn(&dyn Any, u32),
    pub members: &'static [Member],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MemberKind {
    Method,
    Getter,
    Setter,
}

#[derive(Clone, Copy)]
pub struct Member {
    pub name: &'static str,
    pub kind: MemberKind,
    pub is_static: bool,
    pub is_async: bool,
    pub observable: bool,
    pub arity: usize,
    pub invoke: fn(Option<&dyn Any>, Vec<JsValue>) -> Reply,
}

pub enum Reply {
    Sync(Result<JsValue>),
    Async(BoxFuture<'static, Result<JsValue>>),
}

pub fn attach<C: Component>(instance: &dyn Any, reference: u32) {
    receiver::<C>(Some(instance)).handle().link().attach(reference);
}

pub fn receiver<C: Component>(instance: Option<&dyn Any>) -> C {
    instance.and_then(<dyn Any>::downcast_ref::<C>).expect("the receiver has another class").clone()
}

pub fn intercept<C: Component>(component: &C, member: &'static str) -> Option<Target> {
    let handle = component.handle();
    let Some(host) = host() else {
        assert!(handle.is_native(), "{}.{member} is supplied by JavaScript and was called off its thread", C::CLASS);
        return None;
    };
    match (handle.link().0.get(), handle.is_native()) {
        (Some(Origins::Missing), _) => Some(Target::Missing),
        (Some(Origins::Reference(reference)), native) => {
            (!native || host.is_overridden(*reference, member)).then_some(Target::Object(*reference))
        }
        (None, _) if host.is_class_overridden(C::CLASS, member, false) => component_reference(component),
        (None, _) => None,
    }
}

fn component_reference<C: Component>(component: &C) -> Option<Target> {
    component_to_js(component).as_object()?.origin().reference().map(Target::Object)
}

pub fn intercept_static(class: &'static str, member: &'static str) -> Option<Target> {
    host()?.is_class_overridden(class, member, true).then_some(Target::Class(class))
}

pub fn call<T: FromJs>(target: Target, member: &str, arguments: Outgoing) -> Result<T> {
    let value = match target {
        Target::Missing => Err(missing_property(member)),
        target => required_host().call(target, member, arguments.finish()),
    };
    receive(value, member)
}

pub async fn call_async<T: FromJs>(target: Target, member: &str, arguments: Outgoing) -> Result<T> {
    let pending = start(target, member, arguments);
    receive(pending?.await, member)
}

fn start(target: Target, member: &str, arguments: Outgoing) -> Result<BoxFuture<'static, Result<JsValue>>> {
    match target {
        Target::Missing => Err(missing_property(member)),
        target => Ok(required_host().call_async(target, member, arguments.finish())),
    }
}

pub fn missing_property(member: &str) -> Error {
    Error::type_error(format!("Cannot read properties of undefined (reading '{member}')"))
}

fn receive<T: FromJs>(value: Result<JsValue>, member: &str) -> Result<T> {
    let value = value?;
    let undefined = value.is_undefined();
    within(lenient(T::from_js(value), undefined), member, "result")
}

pub fn read<T: FromJs>(target: Target, property: &str) -> Result<T> {
    match target {
        Target::Missing => Err(missing_property(property)),
        target => receive(required_host().read(target, property), property),
    }
}

pub fn write(target: Target, property: &str, value: &impl ToJs) -> Result<()> {
    match target {
        Target::Missing => Err(missing_property(property)),
        target => required_host().write(target, property, value.to_js()),
    }
}

pub fn unwind<T>(outcome: Result<T>) -> T {
    outcome.unwrap_or_else(|error| std::panic::resume_unwind(Box::new(error)))
}

#[derive(Default)]
pub struct Outgoing {
    values: Vec<JsValue>,
    required: usize,
}

impl Outgoing {
    pub fn argument(mut self, value: &impl ToJs) -> Self {
        self.values.push(value.to_js());
        if !value.is_absent() {
            self.required = self.values.len();
        }
        self
    }

    pub fn option<T: ToJs>(mut self, value: &Option<T>) -> Self {
        self.values.push(value.as_ref().map_or(JsValue::Undefined, ToJs::to_js));
        self.required = self.values.len();
        self
    }

    pub fn omittable<T: ToJs>(mut self, value: &Option<T>) -> Self {
        self.values.push(value.as_ref().map_or(JsValue::Undefined, ToJs::to_js));
        if value.is_some() {
            self.required = self.values.len();
        }
        self
    }

    pub fn omittable_options(mut self, value: &impl ToJs) -> Self {
        let options = value.to_js();
        let is_empty = options.as_object().is_some_and(JsObject::is_empty);
        self.values.push(options);
        if !is_empty {
            self.required = self.values.len();
        }
        self
    }

    pub fn finish(mut self) -> Vec<JsValue> {
        self.values.truncate(self.required);
        self.values
    }
}

pub struct Incoming {
    member: &'static str,
    values: std::vec::IntoIter<JsValue>,
    index: usize,
}

impl Incoming {
    pub fn new(member: &'static str, values: Vec<JsValue>) -> Self {
        Self { member, values: values.into_iter(), index: 0 }
    }

    pub fn argument<T: FromJs>(&mut self) -> Result<T> {
        self.index += 1;
        let value = self.values.next();
        let undefined = value.as_ref().is_none_or(JsValue::is_undefined);
        let decoded = lenient(value.map_or_else(T::from_missing, T::from_js), undefined);
        within(decoded, self.member, &format!("argument {}", self.index))
    }
}

pub fn reference(reference: u32) -> JsValue {
    JsValue::Object(JsObject::new().with_origin(Origin::new(reference)))
}

pub fn expand(value: JsValue) -> JsValue {
    match (&value, untag(&value, "$obj")) {
        (JsValue::Object(object), Some(_)) => match object.origin().reference() {
            Some(reference) => required_host().expand(reference),
            None => value,
        },
        _ => value,
    }
}

fn origin(value: &JsValue) -> Option<u32> {
    value.as_object()?.origin().reference()
}

pub fn component_to_js<C: Component>(component: &C) -> JsValue {
    match component.handle().link().0.get() {
        Some(Origins::Missing) => JsValue::Undefined,
        _ => component.handle().link().export(|| required_host().adopt(C::CLASS, Rc::new(component.clone()))),
    }
}

pub fn component_from_js<C: Component>(value: JsValue) -> Result<C> {
    if value.is_nullish() {
        return Ok(C::from_handle(Handle::linked(Link::missing())));
    }
    let reference = origin(&value).ok_or_else(|| mismatch(C::CLASS, &value))?;
    let native = required_host().instance(reference).and_then(|instance| instance.downcast_ref::<C>().cloned());
    Ok(native.unwrap_or_else(|| C::from_handle(Handle::linked(Link::to_reference(reference)))))
}

pub trait FromArguments: Sized {
    fn from_arguments(arguments: Vec<JsValue>) -> Result<Self>;
}

pub trait ToArguments {
    fn to_arguments(&self) -> Vec<JsValue>;
}

macro_rules! arguments {
    ($(($($name:ident $index:tt),*);)*) => {$(
        impl<$($name: FromJs),*> FromArguments for ($($name,)*) {
            #[allow(unused_mut, unused_variables, clippy::unused_unit)]
            fn from_arguments(arguments: Vec<JsValue>) -> Result<Self> {
                let mut arguments = Incoming::new("callback", arguments);
                Ok(($(arguments.argument::<$name>()?,)*))
            }
        }

        impl<$($name: ToJs),*> ToArguments for ($($name,)*) {
            fn to_arguments(&self) -> Vec<JsValue> {
                Outgoing::default()$(.argument(&self.$index))*.finish()
            }
        }
    )*};
}

arguments! {
    ();
    (A 0);
    (A 0, B 1);
    (A 0, B 1, C 2);
    (A 0, B 1, C 2, D 3);
    (A 0, B 1, C 2, D 3, E 4);
}

fn function_reference(value: &JsValue) -> Result<u32> {
    origin(value).filter(|_| untag(value, "$fn").is_some()).ok_or_else(|| mismatch("a function", value))
}

impl<A: FromArguments + 'static, R: ToJs + 'static> ToJs for Callback<A, R> {
    fn to_js(&self) -> JsValue {
        self.link().export(|| {
            let callback = self.clone();
            required_host().export_function(ExportedFunction::Async(Rc::new(move |arguments| {
                let outcome = A::from_arguments(arguments).map(|arguments| callback.call(arguments));
                Box::pin(async move { outcome?.await.map(ToJs::into_js) })
            })))
        })
    }
}

impl<A: ToArguments + 'static, R: FromJs + 'static> FromJs for Callback<A, R> {
    fn from_js(value: JsValue) -> Result<Self> {
        let function = function_reference(&value)?;
        let callback = Self::new(move |arguments: A| {
            let pending = required_host().call_async(Target::Function(function), "callback", arguments.to_arguments());
            async move { receive(pending.await, "callback") }
        });
        Ok(callback.linked(Link::to_reference(function)))
    }
}

impl<A: FromArguments + 'static, R: ToJs + 'static> ToJs for SyncCallback<A, R> {
    fn to_js(&self) -> JsValue {
        self.link().export(|| {
            let callback = self.clone();
            required_host().export_function(ExportedFunction::Sync(Rc::new(move |arguments| {
                callback.call(A::from_arguments(arguments)?).map(ToJs::into_js)
            })))
        })
    }
}

impl<A: ToArguments + 'static, R: FromJs + 'static> FromJs for SyncCallback<A, R> {
    fn from_js(value: JsValue) -> Result<Self> {
        let function = function_reference(&value)?;
        let callback = Self::new(move |arguments: A| {
            receive(required_host().call(Target::Function(function), "callback", arguments.to_arguments()), "callback")
        });
        Ok(callback.linked(Link::to_reference(function)))
    }
}

impl<T: ToJs + Clone + Send + Sync + 'static> ToJs for Promise<T> {
    fn to_js(&self) -> JsValue {
        let promise = self.clone();
        tagged("$promise", Callback::<(), T>::new(move |()| promise.clone()).to_js())
    }
}

impl<T: FromJs + Clone + Send + Sync + 'static> FromJs for Promise<T> {
    fn from_js(value: JsValue) -> Result<Self> {
        let start = untag(&value, "$promise").ok_or_else(|| mismatch("a Promise", &value))?;
        Ok(Self::new(Callback::<(), T>::from_js(start.clone())?.call(())))
    }
}

impl<T: ToJs + Send + 'static> ToJs for AsyncIter<T> {
    fn to_js(&self) -> JsValue {
        self.link().export(|| {
            let items = futures::StreamExt::map(self.clone(), |item| item.map(ToJs::into_js));
            required_host().export_stream(AsyncIter::new(items))
        })
    }
}

impl<T: FromJs + Send + 'static> FromJs for AsyncIter<T> {
    fn from_js(value: JsValue) -> Result<Self> {
        if let JsValue::Array(values) = value {
            return Ok(Self::new(futures::stream::iter(values.into_iter().map(T::from_js))));
        }
        let iterator = origin(&value)
            .filter(|_| untag(&value, "$iter").is_some())
            .ok_or_else(|| mismatch("an async iterable", &value))?;
        let items = required_host().import_stream(iterator);
        let decoded = futures::StreamExt::map(items, |item| receive(item, "iterator"));
        Ok(Self::new(decoded).linked(Link::to_reference(iterator)))
    }
}

impl ToJs for AbortSignal {
    fn to_js(&self) -> JsValue {
        let exported = self.origin().unwrap_or_else(|| {
            let created = required_host().export_signal(self);
            self.set_origin(created);
            created
        });
        reference(exported)
    }
}

impl FromJs for AbortSignal {
    fn from_js(value: JsValue) -> Result<Self> {
        let state = untag(&value, "$signal").ok_or_else(|| mismatch("an AbortSignal", &value))?;
        let imported = required_host().import_signal(origin(&value).ok_or_else(|| mismatch("an AbortSignal", &value))?);
        if !state.is_undefined() {
            imported.abort(decode_error(state.clone()));
        }
        Ok(imported)
    }
}

pub(crate) fn notify_abort(reference: u32, reason: &Error) {
    if let Some(host) = host() {
        host.notify_abort(reference, reason);
    }
}

pub fn make<T: 'static>(value: JsValue) -> Result<T> {
    required_host()
        .make(TypeId::of::<T>(), value)?
        .downcast::<T>()
        .map(|made| *made)
        .map_err(|_| Error::type_error(format!("the host made something other than {}", std::any::type_name::<T>())))
}

pub fn export<T: 'static>(value: &T) -> JsValue {
    unwind(required_host().export(TypeId::of::<T>(), value))
}

fn class_name(name: &str) -> &'static str {
    CLASS_NAMES.with_borrow_mut(|names| match names.get(name) {
        Some(known) => known,
        None => {
            let leaked: &'static str = Box::leak(name.to_owned().into_boxed_str());
            names.insert(leaked);
            leaked
        }
    })
}

pub fn decode_error(value: JsValue) -> Error {
    let Some(details) = untag(&value, "$err").and_then(JsValue::as_object) else {
        return Error::new(Error::NON_ERROR, "");
    };
    let text = |name: &str| details.get(name).and_then(JsValue::as_str);
    let class = class_name(text("kind").unwrap_or(Error::NON_ERROR));
    let message = text("message").unwrap_or_default();
    let parents = details.get("parents").and_then(JsValue::as_array).unwrap_or_default();
    let mut error = Error::new(class, message).with_parents(parents.iter().filter_map(JsValue::as_str).map(class_name));
    if let Some(name) = text("name") {
        error = error.with_name(class_name(name));
    }
    if let Some(code) = text("code") {
        error = error.with_code(code);
    }
    if let Some(status) = details.get("status").and_then(JsValue::as_f64) {
        error = error.with_upstream_status(status as u16);
    }
    if let Some(http) = details.get("http").and_then(JsValue::as_object) {
        let status = http.get("status").and_then(JsValue::as_f64).unwrap_or_default() as u16;
        error = error.with_http(HttpBody { status, body: http.get("body").cloned().unwrap_or_default() });
    }
    for (name, own) in details.get("own").and_then(JsValue::as_object).into_iter().flat_map(JsObject::iter) {
        error = error.with_field(name, own.clone());
    }
    if let Some(cause) = details.get("cause") {
        error = error.with_cause(decode_error(cause.clone()));
    }
    match origin(&value) {
        Some(reference) => error.with_foreign_ref(ForeignRef(reference)),
        None => error,
    }
}

#[macro_export]
macro_rules! foreign_type {
    ($kind:ty) => {
        impl $crate::FromJs for $kind {
            fn from_js(value: $crate::js_compat::JsValue) -> $crate::Result<Self> {
                $crate::bridge::make(value)
            }
        }

        impl $crate::ToJs for $kind {
            fn to_js(&self) -> $crate::js_compat::JsValue {
                $crate::bridge::export(self)
            }
        }
    };
}
