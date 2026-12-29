use proc_macro2::TokenStream;
use quote::quote;
use syn::{ItemFn, Result};

use crate::BRIDGE;
use crate::names::{Case, plain};
use crate::signature::{Bridged, Options};

pub fn expand(mut function: ItemFn) -> Result<TokenStream> {
    let options = Options::take(&mut function.attrs)?;
    let bridged = Bridged::parse(&mut function.sig, options.null)?;
    if !BRIDGE {
        return Ok(quote!(#function));
    }
    let name = &function.sig.ident;
    let visibility = &function.vis;
    let js_name = options.name.clone().unwrap_or_else(|| Case::Camel.apply(&plain(name)));
    let invoke = bridged.invoker(&js_name, &quote!(let _ = instance;), &quote!(super::#name));
    let (is_async, observable, arity) = (bridged.is_async, options.observable, bridged.arity());
    Ok(quote! {
        #function

        #[doc(hidden)]
        #visibility mod #name {
            #[allow(unused_imports)]
            use super::*;

            pub const MEMBER: ::component::bridge::Member = ::component::bridge::Member {
                name: #js_name,
                kind: ::component::bridge::MemberKind::Method,
                is_static: true,
                is_async: #is_async,
                observable: #observable,
                arity: #arity,
                invoke: #invoke,
            };
        }
    })
}
