use component::Model;
use http_server::schema::{Zod, uuid};
use js_compat::JsValue;

use crate::dto::api::repository::{RepositoryMeterDto, RepositoryMetricsDto};
use crate::schema::enums::TicketAction;

fn names_its_target(ticket: &JsValue) -> bool {
    let is_defined = |key| ticket.get(key).is_some_and(|field| !field.is_undefined());
    let action = ticket.get("action").and_then(JsValue::as_str);
    let (wanted, unwanted) = match action == Some(TicketAction::DeleteConnection.as_str()) {
        true => ("connectionId", "repositoryId"),
        false => ("repositoryId", "connectionId"),
    };
    is_defined(wanted) && !is_defined(unwanted)
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(.refine(names_its_target)
    .error("connection.delete takes connectionId; every other action takes repositoryId"))]
pub struct TicketCreateRequestDto {
    pub action: TicketAction,
    #[model(optional)]
    #[zod(uuid().optional().describe("Repository the ticket is bound to, for repository actions"))]
    pub repository_id: Option<String>,
    #[model(optional)]
    #[zod(uuid().optional().describe("Connection the ticket is bound to, for connection actions"))]
    pub connection_id: Option<String>,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct TicketCreateResponseDto {
    #[zod(.describe("IdP URL the browser must be sent to"))]
    pub redirect_to: String,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
#[zod(id = "TicketConnectionDto")]
pub struct TicketConnection {
    pub id: String,
    pub name: String,
    pub repository_count: f64,
    #[zod(.describe("Rolled-up storage across the connection’s repositories (RGW size)."))]
    pub size_bytes: f64,
}

#[derive(Clone, Debug, Model, PartialEq, Zod)]
pub struct TicketDto {
    pub id: String,
    pub action: TicketAction,
    pub repository_id: Option<String>,
    pub repository_name: Option<String>,
    pub metrics: Option<RepositoryMetricsDto>,
    #[model(optional)]
    pub meter: Option<RepositoryMeterDto>,
    #[zod(.describe("Set for connection actions"))]
    pub connection: Option<TicketConnection>,
}
