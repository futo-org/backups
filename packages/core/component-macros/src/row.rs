use proc_macro2::TokenStream;
use quote::quote;
use syn::{DeriveInput, Result};

use crate::model::struct_fields;
use crate::names::local;

pub fn expand(input: DeriveInput) -> Result<TokenStream> {
    let name = &input.ident;
    let owner = name.to_string();
    let row = local("row");
    let reads = struct_fields(&input)?.into_iter().map(|field| {
        let (identifier, kind, column) = (field.identifier, field.kind, field.name);
        match field.rest {
            true => quote!(#identifier: ::std::default::Default::default()),
            false => quote!(#identifier: ::component::model::column::<#kind>(#row.take(#column), #column, #owner)?),
        }
    });
    Ok(quote! {
        impl ::db::FromRow for #name {
            fn from_row(mut #row: ::db::Row) -> ::component::Result<Self> {
                ::component::Result::Ok(Self { #(#reads),* })
            }
        }
    })
}
