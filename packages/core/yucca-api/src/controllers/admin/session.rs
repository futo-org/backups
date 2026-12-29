use component::Result;
use http_server::openapi::{Argument, ArgumentType};
use http_server::server::{Reply, Request};

use crate::app::admin::AdminProviders;
use crate::app::{Controller, Endpoint, Scope};
use crate::controllers::param;
use crate::services::admin::session::SessionService;

pub struct SessionController {
    session: SessionService,
}

impl Controller for SessionController {
    type Providers = AdminProviders;

    const NAME: &'static str = "SessionController";
    const PATH: &'static str = "/session";

    fn new(scope: &Scope<AdminProviders>) -> Self {
        Self { session: scope.providers.session_service.clone() }
    }

    fn endpoints() -> Vec<Endpoint<Self>> {
        vec![
            Endpoint::delete("/:id", "deleteSession", Self::delete_session)
                .auth()
                .status(204)
                .document(|operation| operation.argument(Argument::Path("id", ArgumentType::String))),
        ]
    }
}

impl SessionController {
    async fn delete_session(self, request: Request) -> Result<Reply> {
        self.session.delete(param(&request, "id")).await?;
        Ok(Reply::EMPTY)
    }
}
