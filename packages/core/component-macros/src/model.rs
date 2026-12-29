use proc_macro2::TokenStream;
use quote::{format_ident, quote};
use syn::{Attribute, Data, DeriveInput, Error, Fields, FieldsNamed, Generics, Ident, LitStr, Result, Type, Variant};

use crate::BRIDGE;
use crate::names::{Case, local, plain};

#[derive(Default)]
struct Container {
    case: Option<Case>,
    tag: Option<String>,
    bridge: bool,
}

impl Container {
    fn parse(attributes: &[Attribute]) -> Result<Self> {
        let mut container = Self::default();
        for attribute in attributes.iter().filter(|attribute| attribute.path().is_ident("model")) {
            attribute.parse_nested_meta(|meta| {
                if meta.path.is_ident("rename_all") {
                    container.case = Some(Case::parse(&meta.value()?.parse()?)?);
                } else if meta.path.is_ident("tag") {
                    container.tag = Some(meta.value()?.parse::<LitStr>()?.value());
                } else if meta.path.is_ident("bridge") {
                    container.bridge = true;
                } else {
                    return Err(meta.error("expected rename_all, tag or bridge"));
                }
                Ok(())
            })?;
        }
        Ok(container)
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Presence {
    Null,
    Undefined,
    Optional,
}

pub struct Field {
    pub identifier: Ident,
    pub kind: Type,
    pub name: String,
    pub rest: bool,
    pub flatten: bool,
    pub attributes: Vec<Attribute>,
    presence: Presence,
}

impl Field {
    pub fn is_optional(&self) -> bool {
        self.presence == Presence::Optional
    }

    fn parse(field: &syn::Field, case: Case) -> Result<Self> {
        let Some(identifier) = field.ident.clone() else {
            return Err(Error::new_spanned(field, "fields need names"));
        };
        let mut parsed = Self {
            name: case.apply(&plain(&identifier)),
            identifier,
            kind: field.ty.clone(),
            rest: false,
            flatten: false,
            attributes: field.attrs.clone(),
            presence: Presence::Null,
        };
        for attribute in field.attrs.iter().filter(|attribute| attribute.path().is_ident("model")) {
            attribute.parse_nested_meta(|meta| {
                if meta.path.is_ident("rename") {
                    parsed.name = meta.value()?.parse::<LitStr>()?.value();
                } else if meta.path.is_ident("rest") {
                    parsed.rest = true;
                } else if meta.path.is_ident("flatten") {
                    parsed.flatten = true;
                } else if meta.path.is_ident("undefined") {
                    parsed.presence = Presence::Undefined;
                } else if meta.path.is_ident("optional") {
                    parsed.presence = Presence::Optional;
                } else {
                    return Err(meta.error("expected rename, rest, flatten, undefined or optional"));
                }
                Ok(())
            })?;
        }
        Ok(parsed)
    }

    fn encode(&self, value: &TokenStream, by_value: bool, rest: Option<&TokenStream>) -> TokenStream {
        let (name, object) = (&self.name, local("object"));
        let encoder = match by_value {
            true => quote!(::component::ToJs::into_js),
            false => quote!(::component::ToJs::to_js),
        };
        let reference = match by_value {
            true => quote!(&#value),
            false => quote!(#value),
        };
        let encoded = match self.presence {
            Presence::Null | Presence::Optional => quote!(#encoder(#value)),
            Presence::Undefined if by_value => quote!(::component::model::undefined_if_none(#value)),
            Presence::Undefined => quote!(::component::model::undefined_if_none(#value.as_ref())),
        };
        if self.flatten {
            return quote!(#object.extend(::component::model::open(#encoded, #name).unwrap_or_default()););
        }
        let absent = match self.presence {
            Presence::Optional => quote!(::std::option::Option::is_none(#reference)),
            _ => quote!(::component::ToJs::is_absent(#reference)),
        };
        let skipped = rest.map(|rest| quote!(|| #rest.skips(#name, #reference)));
        quote! {
            if !(#absent #skipped) {
                #object.insert(#name, #encoded);
            }
        }
    }
}

pub fn fields(named: &FieldsNamed, case: Case) -> Result<Vec<Field>> {
    named.named.iter().map(|field| Field::parse(field, case)).collect()
}

pub fn struct_fields(input: &DeriveInput) -> Result<Vec<Field>> {
    let Data::Struct(data) = &input.data else {
        return Err(Error::new_spanned(&input.ident, "expected a struct"));
    };
    let Fields::Named(named) = &data.fields else {
        return Err(Error::new_spanned(&input.ident, "expected named fields"));
    };
    fields(named, Container::parse(&input.attrs)?.case.unwrap_or(Case::Camel))
}

fn encode_all(fields: &[Field], access: impl Fn(&Ident) -> TokenStream, by_value: bool) -> TokenStream {
    let rest = fields.iter().find(|field| field.rest).map(|field| access(&field.identifier));
    let entries = fields
        .iter()
        .filter(|field| !field.rest)
        .map(|field| field.encode(&access(&field.identifier), by_value, rest.as_ref()));
    let object = local("object");
    let spread = rest.as_ref().map(|rest| quote!(#rest.spread(&mut #object);));
    quote!(#(#entries)* #spread)
}

pub fn decode_all(fields: &[Field], source: impl Fn(&Field) -> TokenStream) -> TokenStream {
    let (object, rest) = (local("object"), local("rest"));
    let identifiers = fields.iter().map(|field| &field.identifier);
    let reads = fields.iter().filter(|field| !field.rest).map(|field| {
        let identifier = &field.identifier;
        let read = source(field);
        quote!(let #identifier = #read;)
    });
    let names = fields.iter().filter(|field| !field.rest).map(|field| &field.name);
    let absorb = fields.iter().find(|field| field.rest).map(|field| {
        let identifier = &field.identifier;
        quote! {
            #rest.absorb(#object, &[#(#names),*]);
            let #identifier = #rest;
        }
    });
    quote! {
        let mut #rest = ::component::Rest::default();
        #(#reads)*
        #absorb
        ::component::Result::Ok(Self { #(#identifiers),* })
    }
}

fn read_field(field: &Field, owner: &str) -> TokenStream {
    let (kind, name) = (&field.kind, &field.name);
    let (object, rest) = (local("object"), local("rest"));
    if field.flatten {
        return quote!(<#kind as ::component::FromJs>::from_js(#object.clone().into())?);
    }
    quote!(::component::model::field::<#kind>(&mut #object, #name, #owner, &mut #rest)?)
}

pub fn expand(input: DeriveInput) -> Result<TokenStream> {
    let container = Container::parse(&input.attrs)?;
    if container.bridge && !BRIDGE {
        return Ok(TokenStream::new());
    }
    let name = &input.ident;
    match (&input.data, &container.tag) {
        (Data::Struct(_), None) => expand_struct(name, &input.generics, &struct_fields(&input)?),
        (Data::Enum(data), None) => {
            expand_names(name, &data.variants.iter().collect::<Vec<_>>(), container.case.unwrap_or(Case::Camel))
        }
        (Data::Enum(data), Some(tag)) => {
            expand_tagged(name, &data.variants.iter().collect::<Vec<_>>(), container.case.unwrap_or(Case::Camel), tag)
        }
        _ => Err(Error::new_spanned(name, "Model needs a struct, a string enum or an enum with a tag")),
    }
}

fn expand_struct(name: &Ident, generics: &Generics, fields: &[Field]) -> Result<TokenStream> {
    let owner = name.to_string();
    let object = local("object");
    let borrowed = encode_all(fields, |identifier| quote!((&self.#identifier)), false);
    let moved = encode_all(fields, |identifier| quote!(self.#identifier), true);
    let decoded = decode_all(fields, |field| read_field(field, &owner));
    let known = fields.iter().filter(|field| !field.rest).collect::<Vec<_>>();
    let unset = known.iter().map(|field| {
        let identifier = &field.identifier;
        quote!(::component::ToJs::is_placeholder(&self.#identifier))
    });
    let parameters = generics.type_params().map(|parameter| &parameter.ident).collect::<Vec<_>>();
    let (implementation, arguments, clause) = generics.split_for_impl();
    let bounds = clause.map(|clause| &clause.predicates);
    let placeholder = BRIDGE.then(|| {
        quote! {
            fn placeholder() -> ::std::option::Option<Self> {
                <Self as ::component::FromJs>::from_js(::component::js_compat::JsValue::Object(::component::js_compat::JsObject::new())).ok()
            }
        }
    });
    let is_placeholder = BRIDGE.then(|| {
        quote! {
            fn is_placeholder(&self) -> bool {
                true #(&& #unset)*
            }
        }
    });
    let taken = generics.lifetimes().next().is_none().then(|| {
        quote! {
            impl #implementation ::component::FromJs for #name #arguments
            where
                #(#parameters: ::component::FromJs,)*
                #bounds
            {
                fn from_js(value: ::component::js_compat::JsValue) -> ::component::Result<Self> {
                    let mut #object = ::component::model::open(value, #owner)?;
                    #decoded
                }

                #placeholder
            }
        }
    });
    Ok(quote! {
        impl #implementation ::component::ToJs for #name #arguments
        where
            #(#parameters: ::component::ToJs,)*
            #bounds
        {
            fn to_js(&self) -> ::component::js_compat::JsValue {
                let mut #object = ::component::js_compat::JsObject::new();
                #borrowed
                ::component::js_compat::JsValue::Object(#object)
            }

            fn into_js(self) -> ::component::js_compat::JsValue {
                let mut #object = ::component::js_compat::JsObject::new();
                #moved
                ::component::js_compat::JsValue::Object(#object)
            }

            #is_placeholder
        }

        #taken
    })
}

struct VariantOptions {
    name: String,
    fallback: bool,
}

impl VariantOptions {
    fn parse(variant: &Variant, case: Case) -> Result<Self> {
        let mut options = Self { name: case.apply(&plain(&variant.ident)), fallback: false };
        for attribute in variant.attrs.iter().filter(|attribute| attribute.path().is_ident("model")) {
            attribute.parse_nested_meta(|meta| {
                if meta.path.is_ident("rename") {
                    options.name = meta.value()?.parse::<LitStr>()?.value();
                } else if meta.path.is_ident("undefined") {
                    options.fallback = true;
                } else {
                    return Err(meta.error("expected rename or undefined"));
                }
                Ok(())
            })?;
        }
        Ok(options)
    }
}

fn expand_names(name: &Ident, variants: &[&Variant], case: Case) -> Result<TokenStream> {
    if let Some(variant) = variants.iter().find(|variant| !matches!(variant.fields, Fields::Unit)) {
        return Err(Error::new_spanned(variant, "an enum with fields needs #[model(tag = \"...\")]"));
    }
    let options = variants.iter().map(|variant| VariantOptions::parse(variant, case)).collect::<Result<Vec<_>>>()?;
    let identifiers = variants.iter().map(|variant| &variant.ident).collect::<Vec<_>>();
    let texts = options.iter().map(|options| &options.name).collect::<Vec<_>>();
    let owner = name.to_string();
    let fallback = options.iter().position(|options| options.fallback).unwrap_or(0);
    let first = identifiers.get(fallback);
    let placeholder = BRIDGE.then(|| {
        quote! {
            fn placeholder() -> ::std::option::Option<Self> {
                ::std::option::Option::Some(Self::#first)
            }
        }
    });
    let is_placeholder = BRIDGE.then(|| {
        quote! {
            fn is_placeholder(&self) -> bool {
                matches!(self, Self::#first)
            }
        }
    });
    Ok(quote! {
        impl #name {
            pub const VALUES: &'static [Self] = &[#(Self::#identifiers),*];

            pub const fn as_str(&self) -> &'static str {
                match self {
                    #(Self::#identifiers => #texts,)*
                }
            }

            pub fn parse(text: &str) -> ::std::option::Option<Self> {
                match text {
                    #(#texts => ::std::option::Option::Some(Self::#identifiers),)*
                    _ => ::std::option::Option::None,
                }
            }
        }

        impl ::component::ToJs for #name {
            fn to_js(&self) -> ::component::js_compat::JsValue {
                ::component::js_compat::JsValue::String(::std::borrow::ToOwned::to_owned(self.as_str()))
            }

            #is_placeholder
        }

        impl ::component::FromJs for #name {
            fn from_js(value: ::component::js_compat::JsValue) -> ::component::Result<Self> {
                ::component::js_compat::JsValue::as_str(&value)
                    .and_then(Self::parse)
                    .ok_or_else(|| ::component::model::mismatch(#owner, &value))
            }

            #placeholder
        }
    })
}

fn expand_tagged(name: &Ident, variants: &[&Variant], case: Case, tag: &str) -> Result<TokenStream> {
    let owner = name.to_string();
    let (object, rest) = (local("object"), local("rest"));
    let mut encoders = Vec::new();
    let mut decoders = Vec::new();
    for variant in variants {
        let options = VariantOptions::parse(variant, case)?;
        let (identifier, text) = (&variant.ident, &options.name);
        let (pattern, body, build) = match &variant.fields {
            Fields::Unit => (quote!(Self::#identifier), quote!(), quote!(::component::Result::Ok(Self::#identifier))),
            Fields::Named(named) => {
                let fields = fields(named, Case::Camel)?;
                let identifiers = fields.iter().map(|field| &field.identifier).collect::<Vec<_>>();
                let encode = encode_all(&fields, |identifier| quote!(#identifier), false);
                let reads = fields.iter().map(|field| {
                    let (identifier, read) = (&field.identifier, read_field(field, &owner));
                    quote!(#identifier: #read)
                });
                (
                    quote!(Self::#identifier { #(#identifiers),* }),
                    encode,
                    quote!({
                        let mut #rest = ::component::Rest::default();
                        ::component::Result::Ok(Self::#identifier { #(#reads),* })
                    }),
                )
            }
            Fields::Unnamed(unnamed) if unnamed.unnamed.len() == 1 => {
                let inner = format_ident!("inner");
                (
                    quote!(Self::#identifier(#inner)),
                    quote! {
                        if let ::component::js_compat::JsValue::Object(fields) = ::component::ToJs::to_js(#inner) {
                            #object.extend(fields);
                        }
                    },
                    quote!(::component::FromJs::from_js(::component::js_compat::JsValue::Object(#object)).map(Self::#identifier)),
                )
            }
            _ => return Err(Error::new_spanned(variant, "use named fields or one model")),
        };
        encoders.push(quote! {
            #pattern => {
                #object.insert(#tag, #text);
                #body
            }
        });
        decoders.push(quote!(::std::option::Option::Some(#text) => #build,));
    }
    Ok(quote! {
        impl ::component::ToJs for #name {
            fn to_js(&self) -> ::component::js_compat::JsValue {
                let mut #object = ::component::js_compat::JsObject::new();
                match self {
                    #(#encoders)*
                }
                ::component::js_compat::JsValue::Object(#object)
            }
        }

        impl ::component::FromJs for #name {
            #[allow(unused_mut, unused_variables)]
            fn from_js(value: ::component::js_compat::JsValue) -> ::component::Result<Self> {
                let mut #object = ::component::model::open(value, #owner)?;
                let tag = #object.get(#tag).cloned().unwrap_or_default();
                match ::component::js_compat::JsValue::as_str(&tag) {
                    #(#decoders)*
                    _ => ::component::Result::Err(::component::model::mismatch(#owner, &tag)),
                }
            }
        }
    })
}
