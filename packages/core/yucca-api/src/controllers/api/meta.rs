use component::{Result, ToJs};
use http_server::openapi::ZodDto;
use http_server::server::{Reply, Request};

use crate::app::api::ApiProviders;
use crate::app::{Controller, Endpoint, Scope};
use crate::dto::api::meta::MetaResponseDto;
use crate::services::api::meta::MetaService;

pub struct MetaController {
    meta: MetaService,
}

impl Controller for MetaController {
    type Providers = ApiProviders;

    const NAME: &'static str = "MetaController";
    const PATH: &'static str = "/meta";

    fn new(scope: &Scope<ApiProviders>) -> Self {
        Self { meta: scope.providers.meta_service.clone() }
    }

    fn endpoints() -> Vec<Endpoint<Self>> {
        vec![
            Endpoint::get("/", "getMeta", Self::get_meta)
                .document(|operation| operation.respond(200, MetaResponseDto::dto().clone())),
        ]
    }
}

impl MetaController {
    async fn get_meta(self, _request: Request) -> Result<Reply> {
        Ok(self.meta.get_meta().await?.into_js().into())
    }
}
