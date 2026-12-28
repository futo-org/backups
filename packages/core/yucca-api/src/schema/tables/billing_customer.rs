use component::{Model, Rest, Row};
use js_compat::JsDate;

use crate::schema::enums::BillingProviderName;

#[derive(Clone, Debug, Model, Row)]
pub struct BillingCustomer {
    pub id: String,
    pub user_id: Option<String>,
    pub provider: BillingProviderName,
    pub provider_customer_id: String,
    pub created_at: JsDate,
    pub confirmed_ip: Option<String>,
    pub confirmed_ip_at: Option<JsDate>,
    #[model(rest)]
    pub rest: Rest,
}
