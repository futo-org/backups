use proc_macro2::{TokenStream, TokenTree};
use quote::quote;
use syn::parse::{Parse, ParseStream};
use syn::{
    Attribute, Data, DeriveInput, Error, Expr, GenericArgument, Ident, LitStr, PathArguments, Result, Token, Type,
};

use crate::model::{Field, struct_fields};

#[derive(Default)]
struct Container {
    id: Option<LitStr>,
    unnamed: bool,
    codec: bool,
    strict: bool,
    schema: Option<Expr>,
    chain: TokenStream,
}

impl Parse for Container {
    fn parse(input: ParseStream) -> Result<Self> {
        let mut container = Self::default();
        while !input.is_empty() {
            if input.peek(Token![.]) {
                container.chain = input.parse()?;
                break;
            }
            let option: Ident = input.parse()?;
            match option.to_string().as_str() {
                "unnamed" => container.unnamed = true,
                "codec" => container.codec = true,
                "strict" => container.strict = true,
                "id" => {
                    input.parse::<Token![=]>()?;
                    container.id = Some(input.parse()?);
                }
                "schema" => {
                    input.parse::<Token![=]>()?;
                    container.schema = Some(input.parse()?);
                }
                _ => return Err(Error::new(option.span(), "expected unnamed, codec, strict, id, schema or a chain")),
            }
            if !input.is_empty() {
                input.parse::<Token![,]>()?;
            }
        }
        Ok(container)
    }
}

fn zod_attribute(attributes: &[Attribute]) -> Option<&Attribute> {
    attributes.iter().find(|attribute| attribute.path().is_ident("zod"))
}

pub fn expand(input: DeriveInput) -> Result<TokenStream> {
    let container: Container =
        zod_attribute(&input.attrs).map_or_else(|| Ok(Container::default()), Attribute::parse_args)?;
    match &input.data {
        Data::Enum(_) => Ok(expand_enum(&input.ident, &container)),
        _ => expand_struct(&input, &container),
    }
}

fn expand_enum(name: &Ident, container: &Container) -> TokenStream {
    let id = container.id.as_ref().map(|id| quote!(.id(#id)));
    let chain = &container.chain;
    quote! {
        impl ::http_server::schema::Zod for #name {
            fn schema() -> ::http_server::schema::Schema {
                static SCHEMA: ::std::sync::LazyLock<::http_server::schema::Schema> = ::std::sync::LazyLock::new(|| {
                    ::http_server::schema::enumeration(#name::VALUES.iter().map(#name::as_str)) #chain #id
                });
                SCHEMA.clone()
            }
        }
    }
}

fn expand_struct(input: &DeriveInput, container: &Container) -> Result<TokenStream> {
    let name = &input.ident;
    let base = match &container.schema {
        Some(schema) => quote!((#schema)),
        None => object(input, container.strict)?,
    };
    let own_name = LitStr::new(&name.to_string(), name.span());
    let id = container.id.as_ref().or((!container.unnamed).then_some(&own_name)).map(|id| quote!(.id(#id)));
    let chain = &container.chain;
    if !input.generics.params.is_empty() {
        let parameters = input.generics.type_params().map(|parameter| &parameter.ident);
        let (implementation, arguments, _) = input.generics.split_for_impl();
        return Ok(quote! {
            impl #implementation ::http_server::schema::Zod for #name #arguments
            where
                #(#parameters: ::http_server::schema::Zod,)*
            {
                fn schema() -> ::http_server::schema::Schema {
                    #base #chain
                }
            }
        });
    }
    let constructor = match container.codec {
        true => quote!(codec),
        false => quote!(new),
    };
    Ok(quote! {
        impl ::http_server::schema::Zod for #name {
            fn schema() -> ::http_server::schema::Schema {
                <Self as ::http_server::openapi::ZodDto>::dto().schema().clone()
            }
        }

        impl ::http_server::openapi::ZodDto for #name {
            fn dto() -> &'static ::http_server::openapi::Dto {
                static DTO: ::std::sync::LazyLock<::http_server::openapi::Dto> = ::std::sync::LazyLock::new(|| {
                    ::http_server::openapi::Dto::#constructor(#own_name, #base #chain #id)
                });
                &DTO
            }
        }
    })
}

fn object(input: &DeriveInput, strict: bool) -> Result<TokenStream> {
    let fields = struct_fields(input)?;
    let shape = fields
        .iter()
        .filter(|field| !field.rest && !is_skipped(field))
        .map(|field| {
            let (name, schema) = (&field.name, field_schema(field)?);
            Ok(quote!((#name, #schema)))
        })
        .collect::<Result<Vec<_>>>()?;
    let constructor = match strict {
        true => quote!(strict_object),
        false => quote!(object),
    };
    Ok(quote!(::http_server::schema::#constructor::<&str>([#(#shape),*])))
}

fn is_skipped(field: &Field) -> bool {
    zod_attribute(&field.attributes)
        .is_some_and(|attribute| attribute.parse_args::<Ident>().is_ok_and(|option| option == "skip"))
}

fn field_schema(field: &Field) -> Result<TokenStream> {
    let Some(attribute) = zod_attribute(&field.attributes) else {
        return inferred_schema(field);
    };
    let tokens = &attribute.meta.require_list()?.tokens;
    match tokens.clone().into_iter().next() {
        Some(TokenTree::Punct(first)) if first.as_char() == '.' => {
            let inferred = inferred_schema(field)?;
            Ok(quote!(#inferred #tokens))
        }
        _ => Ok(tokens.clone()),
    }
}

fn inferred_schema(field: &Field) -> Result<TokenStream> {
    let kind = &field.kind;
    if !field.is_optional() {
        return Ok(quote!(<#kind as ::http_server::schema::Zod>::schema()));
    }
    let inner = option_argument(kind).ok_or_else(|| Error::new_spanned(kind, "an optional field is an Option"))?;
    Ok(quote!(<#inner as ::http_server::schema::Zod>::schema().optional()))
}

fn option_argument(kind: &Type) -> Option<&Type> {
    let Type::Path(path) = kind else { return None };
    let last = path.path.segments.last().filter(|segment| segment.ident == "Option")?;
    let PathArguments::AngleBracketed(arguments) = &last.arguments else { return None };
    match arguments.args.first()? {
        GenericArgument::Type(inner) => Some(inner),
        _ => None,
    }
}
