use proc_macro2::TokenStream;
use quote::{format_ident, quote};
use syn::{
    Attribute, Error, FnArg, GenericArgument, Ident, LitStr, Pat, PathArguments, Result, ReturnType, Signature, Type,
};

use crate::names::local;

#[derive(Default)]
pub struct Options {
    pub name: Option<String>,
    pub skip: bool,
    pub is_static: bool,
    pub getter: bool,
    pub setter: bool,
    pub observable: bool,
    pub null: bool,
    pub optional: bool,
}

impl Options {
    pub fn take(attributes: &mut Vec<Attribute>) -> Result<Self> {
        let mut options = Self::default();
        for attribute in attributes.iter().filter(|attribute| attribute.path().is_ident("js")) {
            attribute.parse_nested_meta(|meta| {
                let flag = |name: &str| meta.path.is_ident(name);
                if flag("name") {
                    options.name = Some(meta.value()?.parse::<LitStr>()?.value());
                } else if flag("skip") {
                    options.skip = true;
                } else if flag("static") {
                    options.is_static = true;
                } else if flag("get") {
                    options.getter = true;
                } else if flag("set") {
                    options.setter = true;
                } else if flag("observable") {
                    options.observable = true;
                } else if flag("null") {
                    options.null = true;
                } else if flag("optional") {
                    options.optional = true;
                } else {
                    return Err(meta.error("unknown #[js] option"));
                }
                Ok(())
            })?;
        }
        attributes.retain(|attribute| !attribute.path().is_ident("js"));
        Ok(options)
    }
}

pub struct Parameter {
    pub name: Ident,
    pub kind: ParameterKind,
    options: Options,
}

pub enum ParameterKind {
    Context { by_reference: bool },
    Value { owned: TokenStream, passed: Passed },
}

pub enum Passed {
    Moved,
    Borrowed,
    OptionDeref,
    OptionRef,
}

impl Parameter {
    fn parse(argument: &mut FnArg) -> Result<Option<Self>> {
        let FnArg::Typed(argument) = argument else {
            return Ok(None);
        };
        let options = Options::take(&mut argument.attrs)?;
        let Pat::Ident(pattern) = &*argument.pat else {
            return Err(Error::new_spanned(&argument.pat, "bridged parameters must be plain names"));
        };
        let kind = parameter_kind(&argument.ty)?;
        Ok(Some(Self { name: pattern.ident.clone(), kind, options }))
    }

    pub fn is_context(&self) -> bool {
        matches!(self.kind, ParameterKind::Context { .. })
    }

    pub fn decode(&self) -> TokenStream {
        let (name, incoming) = (&self.name, local("incoming"));
        match &self.kind {
            ParameterKind::Context { .. } => quote!(let #name = ::component::bridge::ctx();),
            ParameterKind::Value { owned, .. } => quote!(let #name = #incoming.argument::<#owned>()?;),
        }
    }

    pub fn pass(&self) -> TokenStream {
        let name = &self.name;
        match &self.kind {
            ParameterKind::Context { by_reference: true } => quote!(&#name),
            ParameterKind::Context { by_reference: false } => quote!(#name),
            ParameterKind::Value { passed, .. } => match passed {
                Passed::Moved => quote!(#name),
                Passed::Borrowed => quote!(&#name),
                Passed::OptionDeref => quote!(#name.as_deref()),
                Passed::OptionRef => quote!(#name.as_ref()),
            },
        }
    }

    pub fn encode(&self) -> TokenStream {
        let name = &self.name;
        match &self.kind {
            ParameterKind::Context { .. } => TokenStream::new(),
            ParameterKind::Value { owned, passed } => {
                let is_option = matches!(passed, Passed::OptionDeref | Passed::OptionRef) || is_option_text(owned);
                match (is_option, self.options.optional) {
                    (true, true) => quote!(.omittable(&#name)),
                    (false, true) => quote!(.omittable_options(&#name)),
                    (true, false) if !self.options.null => quote!(.option(&#name)),
                    _ => quote!(.argument(&#name)),
                }
            }
        }
    }
}

fn is_option_text(owned: &TokenStream) -> bool {
    syn::parse2::<Type>(owned.clone()).is_ok_and(|kind| generic(&kind, "Option").is_some())
}

fn parameter_kind(kind: &Type) -> Result<ParameterKind> {
    let value = |owned, passed| Ok(ParameterKind::Value { owned, passed });
    match kind {
        Type::Reference(reference) if reference.mutability.is_some() => {
            Err(Error::new_spanned(kind, "a bridged parameter cannot be a mutable reference"))
        }
        Type::Reference(reference) if ends_with(&reference.elem, "Ctx") => {
            Ok(ParameterKind::Context { by_reference: true })
        }
        Type::Reference(reference) => value(owned(&reference.elem), Passed::Borrowed),
        Type::ImplTrait(_) => {
            Err(Error::new_spanned(kind, "use Callback, SyncCallback or a concrete type in a bridged method"))
        }
        kind if ends_with(kind, "Ctx") => Ok(ParameterKind::Context { by_reference: false }),
        kind => match generic(kind, "Option") {
            Some(Type::Reference(reference)) => {
                let owned = owned(&reference.elem);
                let passed = if is_unsized(&reference.elem) { Passed::OptionDeref } else { Passed::OptionRef };
                value(quote!(::std::option::Option<#owned>), passed)
            }
            _ => value(quote!(#kind), Passed::Moved),
        },
    }
}

fn is_unsized(kind: &Type) -> bool {
    ends_with(kind, "str") || matches!(kind, Type::Slice(_))
}

fn owned(kind: &Type) -> TokenStream {
    match kind {
        Type::Slice(slice) => {
            let element = &slice.elem;
            quote!(::std::vec::Vec<#element>)
        }
        kind if ends_with(kind, "str") => quote!(::std::string::String),
        kind => quote!(#kind),
    }
}

fn ends_with(kind: &Type, name: &str) -> bool {
    matches!(kind, Type::Path(path) if path.path.segments.last().is_some_and(|segment| segment.ident == name))
}

fn generic<'a>(kind: &'a Type, name: &str) -> Option<&'a Type> {
    let Type::Path(path) = kind else {
        return None;
    };
    let segment = path.path.segments.last().filter(|segment| segment.ident == name)?;
    let PathArguments::AngleBracketed(arguments) = &segment.arguments else {
        return None;
    };
    arguments.args.iter().find_map(|argument| match argument {
        GenericArgument::Type(kind) => Some(kind),
        _ => None,
    })
}

pub struct Outcome {
    pub value: TokenStream,
    pub fallible: bool,
    is_option: bool,
    null: bool,
}

impl Outcome {
    fn parse(output: &ReturnType, null: bool) -> Self {
        let ReturnType::Type(_, kind) = output else {
            return Self { value: quote!(()), fallible: false, is_option: false, null };
        };
        let (value, fallible) = generic(kind, "Result").map_or((&**kind, false), |value| (value, true));
        Self { value: quote!(#value), fallible, is_option: generic(value, "Option").is_some(), null }
    }

    pub fn encode(&self, outcome: &TokenStream) -> TokenStream {
        let encoder = match self.is_option && !self.null {
            true => quote!(::component::model::undefined_if_none),
            false => quote!(::component::ToJs::into_js),
        };
        match self.fallible {
            true => quote!(#outcome.map(#encoder)),
            false => quote!(::std::result::Result::Ok(#encoder(#outcome))),
        }
    }

    pub fn settle(&self, call: &TokenStream) -> TokenStream {
        match self.fallible {
            true => call.clone(),
            false => quote!(::component::bridge::unwind(#call)),
        }
    }
}

pub struct Bridged {
    pub parameters: Vec<Parameter>,
    pub outcome: Outcome,
    pub is_async: bool,
}

impl Bridged {
    pub fn parse(signature: &mut Signature, null: bool) -> Result<Self> {
        if !signature.generics.params.is_empty() {
            return Err(Error::new_spanned(&signature.generics, "bridged methods cannot be generic"));
        }
        let mut parameters = Vec::new();
        for argument in &mut signature.inputs {
            parameters.extend(Parameter::parse(argument)?);
        }
        Ok(Self {
            parameters,
            outcome: Outcome::parse(&signature.output, null),
            is_async: signature.asyncness.is_some(),
        })
    }

    pub fn arity(&self) -> usize {
        self.parameters.iter().filter(|parameter| !parameter.is_context()).count()
    }

    pub fn invoker(&self, label: &str, receiver: &TokenStream, call: &TokenStream) -> TokenStream {
        let decode = self.parameters.iter().map(Parameter::decode);
        let names = self.parameters.iter().map(|parameter| &parameter.name).collect::<Vec<_>>();
        let pass = self.parameters.iter().map(Parameter::pass);
        let (incoming, decoded) = (local("incoming"), local("decoded"));
        let decode = quote! {
            let #decoded = (|| {
                let mut #incoming = ::component::bridge::Incoming::new(#label, arguments);
                #(#decode)*
                ::component::Result::Ok((#(#names,)*))
            })();
        };
        let reply = match self.is_async {
            true => {
                let outcome = self.outcome.encode(&quote!(#call(#(#pass),*).await));
                quote! {
                    ::component::bridge::Reply::Async(::std::boxed::Box::pin(async move {
                        let (#(#names,)*) = #decoded?;
                        #outcome
                    }))
                }
            }
            false => {
                let outcome = self.outcome.encode(&quote!(#call(#(#pass),*)));
                quote! {
                    ::component::bridge::Reply::Sync(#decoded.and_then(|(#(#names,)*)| #outcome))
                }
            }
        };
        quote! {
            {
                #[allow(unused_mut, unused_variables, clippy::let_unit_value, clippy::unit_arg)]
                fn invoke(
                    instance: ::std::option::Option<&dyn ::std::any::Any>,
                    arguments: ::std::vec::Vec<::component::js_compat::JsValue>,
                ) -> ::component::bridge::Reply {
                    #receiver
                    #decode
                    #reply
                }
                invoke
            }
        }
    }

    pub fn outgoing(&self) -> TokenStream {
        let encode = self.parameters.iter().map(Parameter::encode);
        quote!(::component::bridge::Outgoing::default()#(#encode)*)
    }
}

pub fn native_name(name: &Ident) -> Ident {
    format_ident!("__native_{}", crate::names::plain(name))
}
