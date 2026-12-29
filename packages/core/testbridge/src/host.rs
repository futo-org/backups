use std::any::{Any, TypeId};
use std::pin::Pin;
use std::rc::Rc;
use std::task::{Context, Poll};

use component::bridge::{ExportedFunction, Host, Target};
use component::{AbortSignal, AsyncIter, BoxFuture, Ctx, Error, FromJs, Result, ToJs};
use db::Db;
use futures::Stream;
use js_compat::{JsObject, JsValue};
use yucca_api::openid::Configuration;

use crate::codec::encode;
use crate::database;
use crate::seams;
use crate::world::World;

impl Host for World {
    fn ctx(&self) -> Ctx {
        seams::ctx()
    }

    fn is_overridden(&self, reference: u32, member: &'static str) -> bool {
        !self.host("overridden", u64::from(reference), member).is_empty()
    }

    fn is_class_overridden(&self, class: &'static str, member: &'static str, is_static: bool) -> bool {
        let separator = if is_static { '.' } else { '#' };
        !self.host("overridden.class", 0, &format!("{class}{separator}{member}")).is_empty()
    }

    fn call(&self, target: Target, member: &str, arguments: Vec<JsValue>) -> Result<JsValue> {
        self.try_ask("call", &call_payload(target, member, arguments))
    }

    fn call_async(&self, target: Target, member: &str, arguments: Vec<JsValue>) -> BoxFuture<'static, Result<JsValue>> {
        self.request("call.async", &call_payload(target, member, arguments))
    }

    fn read(&self, target: Target, property: &str) -> Result<JsValue> {
        self.try_ask("read", &call_payload(target, property, Vec::new()))
    }

    fn write(&self, target: Target, property: &str, value: JsValue) -> Result<()> {
        self.try_ask("write", &call_payload(target, property, vec![value])).map(|_| ())
    }

    fn instance(&self, reference: u32) -> Option<Rc<dyn Any>> {
        self.tables.instances.borrow().get(&reference).cloned()
    }

    fn adopt(&self, class: &'static str, instance: Rc<dyn Any>) -> u32 {
        let reference = parse(&self.host("adopt", 0, class));
        self.tables.instances.borrow_mut().insert(reference, instance);
        reference
    }

    fn expand(&self, reference: u32) -> JsValue {
        crate::codec::decode(&self.host("expand", u64::from(reference), ""))
    }

    fn export_function(&self, function: ExportedFunction) -> u32 {
        let id = self.next_id();
        let kind = if matches!(function, ExportedFunction::Sync(_)) { "sync" } else { "async" };
        self.tables.functions.borrow_mut().insert(id, Rc::new(function));
        parse(&self.host("function", id, kind))
    }

    fn export_stream(&self, stream: AsyncIter<JsValue>) -> u32 {
        let id = self.next_id();
        self.tables.streams.borrow_mut().insert(id, stream);
        parse(&self.host("iterator", id, ""))
    }

    fn import_stream(&self, reference: u32) -> AsyncIter<JsValue> {
        AsyncIter::new(ImportedStream { id: self.next_id(), reference, pending: None, done: false })
    }

    fn export_signal(&self, signal: &AbortSignal) -> u32 {
        let reference = parse(&self.host("signal", 0, ""));
        self.tables.signals.borrow_mut().insert(reference, signal.clone());
        if let Some(reason) = signal.reason() {
            self.notify_abort(reference, &reason);
        }
        reference
    }

    fn import_signal(&self, reference: u32) -> AbortSignal {
        let mut signals = self.tables.signals.borrow_mut();
        let signal = signals.entry(reference).or_insert_with(|| {
            let signal = AbortSignal::new();
            signal.set_origin(reference);
            signal
        });
        signal.clone()
    }

    fn notify_abort(&self, reference: u32, reason: &Error) {
        self.host("signal.abort", u64::from(reference), &encode(&reason.to_js()));
    }

    fn make(&self, kind: TypeId, value: JsValue) -> Result<Box<dyn Any>> {
        match kind {
            _ if kind == TypeId::of::<Db>() => database::open(&value).map(|db| Box::new(db) as Box<dyn Any>),
            _ if kind == TypeId::of::<Configuration>() => {
                openid_configuration(self, &value).map(|configuration| Box::new(configuration) as Box<dyn Any>)
            }
            _ => Err(Error::type_error("no factory is registered for this type in testbridge/src/host.rs")),
        }
    }

    fn export(&self, _: TypeId, value: &dyn Any) -> Result<JsValue> {
        let origin = value.downcast_ref::<Db>().and_then(Db::origin);
        origin
            .map(|origin| component::bridge::reference(origin.0))
            .ok_or_else(|| Error::type_error("only a value that came from JavaScript can be handed back to it"))
    }
}

fn openid_configuration(world: &World, configuration: &JsValue) -> Result<Configuration> {
    let reference = configuration.as_object().and_then(|object| object.origin().reference());
    let target = reference.map_or(Target::Missing, Target::Object);
    let metadata = |member: &str| JsObject::from_js(world.call(target, member, Vec::new())?);
    let client = metadata("clientMetadata")?;
    let text = |name: &str| client.get(name).and_then(JsValue::as_str);
    Configuration::new(metadata("serverMetadata")?, text("client_id").unwrap_or_default(), text("client_secret"))
}

fn parse(reference: &str) -> u32 {
    reference.parse().expect("the glue answers with a reference")
}

fn call_payload(target: Target, member: &str, arguments: Vec<JsValue>) -> JsValue {
    let target = match target {
        Target::Object(reference) => JsValue::from(reference),
        Target::Function(reference) => JsValue::Array(vec![reference.into()].into()),
        Target::Class(class) => class.into(),
        Target::Missing => JsValue::Undefined,
    };
    JsObject::new().with("target", target).with("member", member).with("arguments", arguments).into()
}

struct ImportedStream {
    id: u64,
    reference: u32,
    pending: Option<BoxFuture<'static, Result<JsValue>>>,
    done: bool,
}

impl Stream for ImportedStream {
    type Item = Result<JsValue>;

    fn poll_next(self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let stream = self.get_mut();
        if stream.done {
            return Poll::Ready(None);
        }
        let (id, reference) = (stream.id, stream.reference);
        let pending = stream.pending.get_or_insert_with(|| {
            World::current()
                .request("iterator.next", &JsValue::Array(vec![(id as f64).into(), reference.into()].into()))
        });
        let step = futures::ready!(pending.as_mut().poll(context));
        stream.pending = None;
        Poll::Ready(match step {
            Ok(JsValue::Array(mut item)) if !item.is_empty() => Some(Ok(item.remove(0))),
            Ok(_) => {
                stream.done = true;
                None
            }
            Err(error) => {
                stream.done = true;
                Some(Err(error))
            }
        })
    }
}

impl Drop for ImportedStream {
    fn drop(&mut self) {
        if !self.done {
            crate::seams::host_if_present(|world| {
                world.host("iterator.return", self.id, "");
            });
        }
    }
}
