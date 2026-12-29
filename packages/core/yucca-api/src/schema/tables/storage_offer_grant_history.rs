use component::{Model, Rest, Row};

#[derive(Clone, Debug, Model, Row)]
pub struct StorageOfferGrantHistory {
    pub entitlement_id: String,
    pub claim_id: String,
    pub revision: f64,
    #[model(rest)]
    pub rest: Rest,
}
