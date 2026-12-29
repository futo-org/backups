use std::sync::{Arc, Mutex, PoisonError};

use component::{Ctx, Error, JsUrl, Model, Result, component};

use crate::env::worker::WorkerEnv;
use crate::repositories::rgw::{RgwRepository, RgwRepositoryOptions};
use crate::repositories::topology::{Topology, TopologyRepository};

#[derive(Clone, Model)]
#[model(bridge)]
pub struct FleetCluster {
    pub site_code: String,
    pub cluster_code: String,
    pub rgw: RgwRepository,
}

#[derive(Default)]
struct Fleet {
    clusters: Vec<FleetCluster>,
    topology: Option<Arc<Topology>>,
}

#[component]
pub struct RgwFleetRepository {
    ctx: Ctx,
    topology: TopologyRepository,
    fleet: Mutex<Fleet>,
}

#[component]
impl RgwFleetRepository {
    pub fn new(ctx: Ctx, topology: TopologyRepository) -> Self {
        Self { ctx, topology, fleet: Mutex::default() }
    }

    pub fn clusters(&self) -> Result<Vec<FleetCluster>> {
        let topology = self.topology.get()?;
        let mut fleet = self.fleet.lock().unwrap_or_else(PoisonError::into_inner);
        if !fleet.topology.as_ref().is_some_and(|known| Arc::ptr_eq(known, &topology)) {
            *fleet = Fleet { clusters: self.connect(&topology)?, topology: Some(topology) };
        }
        Ok(fleet.clusters.clone())
    }

    fn connect(&self, topology: &Topology) -> Result<Vec<FleetCluster>> {
        let mut clusters = Vec::new();
        for site in &topology.sites {
            for cluster in &site.clusters {
                let endpoint = cluster.rgw_admin_endpoint.as_deref().filter(|endpoint| !endpoint.is_empty());
                let Some(endpoint) = endpoint else { continue };
                let (access_key_id, secret_access_key) = self.credentials(&cluster.code)?;
                let options = RgwRepositoryOptions {
                    cluster_code: cluster.code.clone(),
                    endpoint: JsUrl(endpoint.to_owned()),
                    access_key_id,
                    secret_access_key,
                };
                clusters.push(FleetCluster {
                    site_code: site.code.clone(),
                    cluster_code: cluster.code.clone(),
                    rgw: RgwRepository::new(self.ctx.clone(), options)?,
                });
            }
        }
        Ok(clusters)
    }

    fn credentials(&self, code: &str) -> Result<(String, String)> {
        let suffix = code.to_uppercase().replace('-', "_");
        let env = WorkerEnv::new(&self.ctx);
        let access_key_id = self.variable("RADOS_ACCESS_KEY_ID", &suffix).or_else(|| env.rados_access_key_id());
        let secret_access_key =
            self.variable("RADOS_SECRET_ACCESS_KEY", &suffix).or_else(|| env.rados_secret_access_key());
        let present = |value: Option<String>| value.filter(|value| !value.is_empty());
        present(access_key_id).zip(present(secret_access_key)).ok_or_else(|| {
            Error::plain(format!(
                "No RGW admin credentials for cluster '{code}' \
                 (set RADOS_ACCESS_KEY_ID_{suffix}/RADOS_SECRET_ACCESS_KEY_{suffix} or the RADOS_* fallback, \
                 or remove rgw_admin_endpoint from the topology entry)"
            ))
        })
    }

    fn variable(&self, name: &str, suffix: &str) -> Option<String> {
        self.ctx.env.get(&format!("{name}_{suffix}")).as_str().map(str::to_owned)
    }
}
