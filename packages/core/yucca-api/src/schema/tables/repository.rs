use component::{Model, Rest, Row};

#[derive(Clone, Debug, Model, Row)]
pub struct Repository {
    pub id: String,
    pub user_id: String,
    pub worm: bool,
    pub name: String,
    pub site_code: String,
    pub storage_cluster_code: String,
    pub connection_id: String,
    #[model(rest)]
    pub rest: Rest,
}
