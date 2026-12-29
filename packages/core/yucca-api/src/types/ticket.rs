use component::{Model, Rest, ToJs};
use js_compat::{JsDate, JsObject, JsValue};

use crate::dto::api::ticket::TicketConnection;
use crate::schema::enums::TicketAction;
use crate::schema::tables::ticket::Ticket;

#[derive(Clone, Debug, Model)]
pub struct SpentTicket {
    pub id: String,
    pub user_id: String,
    pub valid_at: Option<JsDate>,
}

impl SpentTicket {
    pub fn audit_detail(&self, repository: impl ToJs) -> JsValue {
        let ticket = JsObject::new().with("id", self.id.as_str()).with("validAt", self.valid_at);
        JsObject::new().with("ticket", ticket).with("repository", repository.into_js()).into()
    }
}

impl From<Ticket> for SpentTicket {
    fn from(ticket: Ticket) -> Self {
        Self { id: ticket.id, user_id: ticket.user_id, valid_at: ticket.valid_at }
    }
}

#[derive(Clone, Debug, Model)]
pub struct TicketDetails {
    pub id: String,
    pub action: TicketAction,
    pub repository_id: Option<String>,
    pub repository_name: Option<String>,
    pub metrics: Option<JsObject>,
    #[model(undefined)]
    pub meter: Option<JsObject>,
    pub connection: Option<TicketConnection>,
    #[model(rest)]
    pub rest: Rest,
}
