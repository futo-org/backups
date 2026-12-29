use proc_macro2::TokenStream;
use quote::{format_ident, quote};
use syn::visit_mut::{self, VisitMut};
use syn::{Error, Expr, ExprPath, ExprStruct, Ident, ImplItem, ImplItemFn, ItemImpl, Result, Type, Visibility};

use crate::BRIDGE;
use crate::names::{camel, local, plain};
use crate::signature::{Bridged, Options, native_name};

struct Construction {
    state: Ident,
}

impl VisitMut for Construction {
    fn visit_expr_mut(&mut self, expression: &mut Expr) {
        visit_mut::visit_expr_mut(self, expression);
        let state = &self.state;
        let built = match expression {
            Expr::Struct(ExprStruct { path, fields, rest: None, .. }) if path.is_ident("Self") => {
                quote!(<Self as ::std::convert::From<#state>>::from(#state { #fields }))
            }
            Expr::Path(ExprPath { path, .. }) if path.is_ident("Self") => {
                quote!(<Self as ::std::convert::From<#state>>::from(#state))
            }
            _ => return,
        };
        *expression = Expr::Verbatim(built);
    }
}

pub fn expand(mut item: ItemImpl) -> Result<TokenStream> {
    let name = class_name(&item)?;
    let mut construction = Construction { state: format_ident!("{name}State") };
    let mut items = Vec::new();
    let mut members = Vec::new();
    let mut dependencies = Vec::new();
    let mut construct = quote!(::std::option::Option::None);
    for item in std::mem::take(&mut item.items) {
        let ImplItem::Fn(mut function) = item else {
            items.push(item);
            continue;
        };
        construction.visit_block_mut(&mut function.block);
        let options = Options::take(&mut function.attrs)?;
        if options.skip || !matches!(function.vis, Visibility::Public(_)) {
            items.push(ImplItem::Fn(function));
        } else if function.sig.ident == "new" {
            let bridged = Bridged::parse(&mut function.sig, false)?;
            let given = bridged.parameters.iter().filter(|parameter| !parameter.is_context());
            dependencies = given.map(|parameter| camel(&parameter.name)).collect();
            construct = constructor(&name, &bridged);
            items.push(ImplItem::Fn(function));
        } else {
            let (native, public, member) = method(&name, function, &options)?;
            items.extend(public);
            items.push(native);
            members.push(member);
        }
    }
    item.items = items;
    let class = name.to_string();
    let registered = BRIDGE.then(|| {
        quote! {
            impl ::component::bridge::Registered for #name {
                const INFO: ::component::bridge::ClassInfo = ::component::bridge::ClassInfo {
                    name: #class,
                    dependencies: &[#(#dependencies),*],
                    construct: #construct,
                    attach: ::component::bridge::attach::<#name>,
                    members: &[#(#members),*],
                };
            }
        }
    });
    Ok(quote!(#item #registered))
}

fn class_name(item: &ItemImpl) -> Result<Ident> {
    let unsupported = || Error::new_spanned(&item.self_ty, "#[component] needs an inherent impl of a plain type");
    match &*item.self_ty {
        Type::Path(path) if item.trait_.is_none() => path.path.get_ident().cloned().ok_or_else(unsupported),
        _ => Err(unsupported()),
    }
}

fn constructor(name: &Ident, bridged: &Bridged) -> TokenStream {
    let decode = bridged.parameters.iter().map(|parameter| parameter.decode());
    let pass = bridged.parameters.iter().map(|parameter| parameter.pass());
    let (label, incoming) = (format!("new {name}"), local("incoming"));
    let failure = bridged.outcome.fallible.then(|| quote!(?));
    quote! {
        ::std::option::Option::Some({
            #[allow(unused_mut, unused_variables)]
            fn construct(
                arguments: ::std::vec::Vec<::component::js_compat::JsValue>,
            ) -> ::component::Result<::std::rc::Rc<dyn ::std::any::Any>> {
                let mut #incoming = ::component::bridge::Incoming::new(#label, arguments);
                #(#decode)*
                ::component::Result::Ok(::std::rc::Rc::new(<#name>::new(#(#pass),*)#failure))
            }
            construct
        })
    }
}

fn method(
    class: &Ident,
    mut function: ImplItemFn,
    options: &Options,
) -> Result<(ImplItem, Option<ImplItem>, TokenStream)> {
    let bridged = Bridged::parse(&mut function.sig, options.null)?;
    if !BRIDGE {
        return Ok((ImplItem::Fn(function), None, TokenStream::new()));
    }
    let receiver = function.sig.receiver();
    if options.is_static == receiver.is_some() {
        return Err(Error::new_spanned(&function.sig.ident, "only a #[js(static)] method has no receiver"));
    }
    if receiver.is_some_and(|receiver| receiver.reference.is_none() || receiver.mutability.is_some()) {
        return Err(Error::new_spanned(receiver, "bridged methods take &self"));
    }
    let js_name = options.name.clone().unwrap_or_else(|| property_name(&function.sig.ident, options));
    let mut native = function.clone();
    native.sig.ident = native_name(&function.sig.ident);
    native.vis = Visibility::Inherited;
    let member = member(class, &bridged, &native.sig.ident, &js_name, options);
    for argument in &mut function.sig.inputs {
        if let syn::FnArg::Typed(argument) = argument
            && let syn::Pat::Ident(pattern) = &mut *argument.pat
        {
            pattern.mutability = None;
        }
    }
    let public = dispatcher(class, function, &bridged, &native.sig.ident, &js_name, options)?;
    native.attrs.push(syn::parse_quote!(#[allow(clippy::too_many_arguments)]));
    Ok((ImplItem::Fn(native), Some(public), member))
}

fn property_name(name: &Ident, options: &Options) -> String {
    let name = plain(name);
    let name = name.strip_prefix("set_").filter(|_| options.setter).unwrap_or(&name);
    crate::names::Case::Camel.apply(name)
}

fn member(class: &Ident, bridged: &Bridged, native: &Ident, js_name: &str, options: &Options) -> TokenStream {
    let component = local("component");
    let (receiver, call) = match options.is_static {
        true => (quote!(let _ = instance;), quote!(<#class>::#native)),
        false => {
            (quote!(let #component = ::component::bridge::receiver::<#class>(instance);), quote!(#component.#native))
        }
    };
    let invoke = bridged.invoker(&format!("{class}.{js_name}"), &receiver, &call);
    let kind = match (options.getter, options.setter) {
        (true, _) => quote!(Getter),
        (_, true) => quote!(Setter),
        _ => quote!(Method),
    };
    let (is_static, is_async, observable) = (options.is_static, bridged.is_async, options.observable);
    let arity = bridged.arity();
    quote! {
        ::component::bridge::Member {
            name: #js_name,
            kind: ::component::bridge::MemberKind::#kind,
            is_static: #is_static,
            is_async: #is_async,
            observable: #observable,
            arity: #arity,
            invoke: #invoke,
        }
    }
}

fn dispatcher(
    class: &Ident,
    mut function: ImplItemFn,
    bridged: &Bridged,
    native: &Ident,
    js_name: &str,
    options: &Options,
) -> Result<ImplItem> {
    let names = bridged.parameters.iter().map(|parameter| &parameter.name).collect::<Vec<_>>();
    let awaited = bridged.is_async.then(|| quote!(.await));
    let class_name = class.to_string();
    let (target, native_call) = match options.is_static {
        true => (
            quote!(::component::bridge::intercept_static(#class_name, #js_name)),
            quote!(Self::#native(#(#names),*)#awaited),
        ),
        false => (quote!(::component::bridge::intercept(self, #js_name)), quote!(self.#native(#(#names),*)#awaited)),
    };
    let (value, intercepted) = (&bridged.outcome.value, local("intercepted"));
    let forwarded = match (options.getter, options.setter, bridged.is_async) {
        (true, ..) => quote!(::component::bridge::read::<#value>(#intercepted, #js_name)),
        (_, true, _) => quote!(::component::bridge::write(#intercepted, #js_name, &#(#names)*)),
        (_, _, true) => {
            let outgoing = bridged.outgoing();
            quote!(::component::bridge::call_async::<#value>(#intercepted, #js_name, #outgoing).await)
        }
        (_, _, false) => {
            let outgoing = bridged.outgoing();
            quote!(::component::bridge::call::<#value>(#intercepted, #js_name, #outgoing))
        }
    };
    let settled = bridged.outcome.settle(&forwarded);
    function.attrs.push(syn::parse_quote!(#[allow(clippy::too_many_arguments, clippy::let_unit_value)]));
    function.block = syn::parse2(quote!({
        if let ::std::option::Option::Some(#intercepted) = #target {
            return #settled;
        }
        #native_call
    }))?;
    Ok(ImplItem::Fn(function))
}
