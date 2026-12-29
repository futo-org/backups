use component::{Result, ToJs};
use http_server::openapi::{Argument, ArgumentType, ZodDto};
use http_server::server::{Reply, Request, parse_uuid};

use crate::app::api::ApiProviders;
use crate::app::{Controller, Endpoint, Scope};
use crate::controllers::param;
use crate::dto::api::session::{UserSessionListResponseDto, UserSessionRevokeOthersResponseDto};
use crate::middleware::auth::auth;
use crate::services::api::session::SessionService;

pub struct SessionController {
    sessions: SessionService,
}

impl Controller for SessionController {
    type Providers = ApiProviders;

    const NAME: &'static str = "SessionController";
    const PATH: &'static str = "/sessions";

    fn new(scope: &Scope<ApiProviders>) -> Self {
        Self { sessions: scope.providers.session_service.clone() }
    }

    fn endpoints() -> Vec<Endpoint<Self>> {
        vec![
            Endpoint::get("/", "listSessions", Self::list_sessions)
                .auth()
                .document(|operation| operation.respond(200, UserSessionListResponseDto::dto().clone())),
            Endpoint::delete("/others", "revokeOtherWebSessions", Self::revoke_other_web_sessions)
                .auth()
                .document(|operation| operation.respond(200, UserSessionRevokeOthersResponseDto::dto().clone())),
            Endpoint::delete("/:id", "revokeSession", Self::revoke_session)
                .auth()
                .status(204)
                .document(|operation| operation.argument(Argument::Path("id", ArgumentType::String))),
        ]
    }
}

impl SessionController {
    async fn list_sessions(self, request: Request) -> Result<Reply> {
        self.sessions.list(auth(&request)?).await?.serialize().map(Reply::from)
    }

    async fn revoke_other_web_sessions(self, request: Request) -> Result<Reply> {
        Ok(self.sessions.revoke_other_web_sessions(auth(&request)?).await?.into_js().into())
    }

    async fn revoke_session(self, request: Request) -> Result<Reply> {
        let id = parse_uuid(param(&request, "id"))?;
        self.sessions.revoke(auth(&request)?, id).await?;
        Ok(Reply::EMPTY)
    }
}
