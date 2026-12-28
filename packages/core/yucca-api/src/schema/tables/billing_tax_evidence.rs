use component::{Model, Rest, Row};
use js_compat::JsDate;

use crate::schema::enums::BillingEvidenceSource;

#[derive(Clone, Debug, Model, Row)]
pub struct BillingTaxEvidence {
    pub id: String,
    pub billing_customer_id: String,
    pub source: BillingEvidenceSource,
    pub billing_country: String,
    pub billing_postcode: Option<String>,
    pub ip_address: Option<String>,
    pub collected_at: JsDate,
    #[model(rest)]
    pub rest: Rest,
}
