mod class;
mod function;
mod model;
mod names;
mod row;
mod signature;
mod state;
mod zod;

use proc_macro::TokenStream;
use syn::{DeriveInput, Error, Item, parse_macro_input};

const BRIDGE: bool = cfg!(feature = "bridge");

#[proc_macro_attribute]
pub fn component(attribute: TokenStream, item: TokenStream) -> TokenStream {
    if !attribute.is_empty() {
        return Error::new(proc_macro2::Span::call_site(), "#[component] takes no arguments")
            .into_compile_error()
            .into();
    }
    let expanded = match parse_macro_input!(item as Item) {
        Item::Struct(item) => state::expand(item),
        Item::Impl(item) => class::expand(item),
        item => Err(Error::new_spanned(item, "#[component] goes on a struct and on its impl block")),
    };
    finish(expanded)
}

#[proc_macro_attribute]
pub fn js_function(_: TokenStream, item: TokenStream) -> TokenStream {
    finish(function::expand(parse_macro_input!(item as syn::ItemFn)))
}

#[proc_macro_derive(Model, attributes(model))]
pub fn model(item: TokenStream) -> TokenStream {
    finish(model::expand(parse_macro_input!(item as DeriveInput)))
}

#[proc_macro_derive(Row, attributes(model))]
pub fn row(item: TokenStream) -> TokenStream {
    finish(row::expand(parse_macro_input!(item as DeriveInput)))
}

#[proc_macro_derive(Zod, attributes(zod, model))]
pub fn zod(item: TokenStream) -> TokenStream {
    finish(zod::expand(parse_macro_input!(item as DeriveInput)))
}

fn finish(expanded: syn::Result<proc_macro2::TokenStream>) -> TokenStream {
    expanded.unwrap_or_else(Error::into_compile_error).into()
}
