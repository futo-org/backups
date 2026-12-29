use component::{Ctx, Error, Result, component};
use js_compat::json_parse;

use crate::env::Env;
use crate::repositories::storage::StorageRepository;
use crate::repositories::topology::TopologyRepository;
use crate::utils::js::from_js_error;

#[component]
pub struct TopologyService {
    ctx: Ctx,
    storage: StorageRepository,
    topology: TopologyRepository,
}

#[component]
impl TopologyService {
    pub fn new(ctx: Ctx, storage: StorageRepository, topology: TopologyRepository) -> Self {
        Self { ctx, storage, topology }
    }

    pub async fn on_module_init(&self) -> Result<()> {
        let file = Env::new(&self.ctx).topology_file();
        let raw = self
            .storage
            .read_file(&file)
            .await
            .map_err(|error| Error::plain(format!("Failed to read topology file '{file}': {}", error.message())))?;
        let loaded = json_parse(&raw).map_err(from_js_error).and_then(|input| self.topology.load(input));
        loaded.map(drop).map_err(|error| Error::plain(format!("Invalid topology file '{file}': {}", error.message())))
    }
}
