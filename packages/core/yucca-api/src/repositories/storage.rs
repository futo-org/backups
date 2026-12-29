use component::{Ctx, Result, component};

use crate::utils::files;

#[component]
pub struct StorageRepository {
    #[allow(dead_code)]
    ctx: Ctx,
}

#[component]
impl StorageRepository {
    pub fn new(ctx: Ctx) -> Self {
        Self { ctx }
    }

    pub async fn read_file(&self, path: &str) -> Result<String> {
        files::read_text(path).await
    }
}
