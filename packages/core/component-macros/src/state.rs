use proc_macro2::TokenStream;
use quote::{format_ident, quote};
use syn::{ItemStruct, Result};

use crate::BRIDGE;

pub fn expand(mut item: ItemStruct) -> Result<TokenStream> {
    let name = item.ident.clone();
    let state = format_ident!("{name}State");
    let visibility = item.vis.clone();
    item.ident = state.clone();
    let class = name.to_string();
    let bridge = BRIDGE.then(|| {
        quote! {
            impl ::component::bridge::Component for #name {
                const CLASS: &'static str = #class;
                type State = #state;

                fn handle(&self) -> &::component::Handle<#state> {
                    &self.0
                }

                fn from_handle(handle: ::component::Handle<#state>) -> Self {
                    Self(handle)
                }
            }

            impl ::component::ToJs for #name {
                fn to_js(&self) -> ::component::js_compat::JsValue {
                    ::component::bridge::component_to_js(self)
                }
            }

            impl ::component::FromJs for #name {
                fn from_js(value: ::component::js_compat::JsValue) -> ::component::Result<Self> {
                    ::component::bridge::component_from_js(value)
                }
            }
        }
    });
    Ok(quote! {
        #[derive(Clone)]
        #visibility struct #name(::component::Handle<#state>);

        #[doc(hidden)]
        #item

        impl ::std::convert::From<#state> for #name {
            fn from(state: #state) -> Self {
                Self(::component::Handle::new(state))
            }
        }

        impl ::std::ops::Deref for #name {
            type Target = #state;

            fn deref(&self) -> &#state {
                &self.0
            }
        }

        impl ::std::fmt::Debug for #name {
            fn fmt(&self, formatter: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
                formatter.write_str(#class)
            }
        }

        #bridge
    })
}
