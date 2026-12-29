use component::{Callback, Result, ToJs, component};

use crate::enums::DatabaseLock;
use crate::repositories::database::DatabaseRepository;

#[component]
pub struct DatabaseService {
    repository: DatabaseRepository,
}

#[component]
impl DatabaseService {
    pub fn new(repository: DatabaseRepository) -> Self {
        Self { repository }
    }

    pub async fn on_application_bootstrap(&self) -> Result<()> {
        let repository = self.repository.clone();
        let migrate = Callback::new(move |()| {
            let repository = repository.clone();
            async move { repository.run_migrations().await.map(ToJs::into_js) }
        });
        self.repository.with_lock(DatabaseLock::Migrations, migrate).await.map(drop)
    }
}
