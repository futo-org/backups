use component::{Model, Rest, Row};
use js_compat::JsDate;

use crate::schema::enums::TicketAction;

#[derive(Clone, Debug, Model, Row)]
pub struct Ticket {
    pub id: String,
    pub token: String,
    pub oidc_state: String,
    pub oidc_code_verifier: String,
    pub user_id: String,
    pub repository_id: Option<String>,
    pub action: TicketAction,
    pub valid_at: Option<JsDate>,
    pub expires_at: JsDate,
    pub consumed_at: Option<JsDate>,
    pub created_at: JsDate,
    pub connection_id: Option<String>,
    #[model(rest)]
    pub rest: Rest,
}
