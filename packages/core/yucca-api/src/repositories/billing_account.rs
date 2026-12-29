use component::component;
use db::Db;

#[component]
pub struct BillingAccountRepository {
    db: Db,
}

#[component]
impl BillingAccountRepository {
    pub fn new(db: Db) -> Self {
        Self { db }
    }

    #[js(get)]
    pub fn db(&self) -> Db {
        self.db.clone()
    }
}
