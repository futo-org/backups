use backups_shared::connections::billable_bytes;
use backups_shared::logger::LoggerRepository;
use component::{CronJob, Ctx, Result, component};
use indexmap::IndexMap;
use js_compat::JsObject;
use telemetry::{Gauge, MetricOptions, MetricService};

use crate::env::{Env, NodeEnv};
use crate::repositories::connection_metrics::{ConnectionMetric, ConnectionMetricsRepository, ConnectionRollup};
use crate::repositories::meter::{MeterReading, MeterRepository};
use crate::repositories::repository::{RepositoryLocation, RepositoryRepository};
use crate::repositories::rgw::BucketStats;
use crate::repositories::rgw_fleet::{FleetCluster, RgwFleetRepository};

#[component]
pub struct MetricsService {
    ctx: Ctx,
    logger: LoggerRepository,
    fleet: RgwFleetRepository,
    meter: MeterRepository,
    repositories: RepositoryRepository,
    connection_metrics: ConnectionMetricsRepository,
    repository_size_bytes: Gauge,
    repository_object_count: Gauge,
    connection_billable_bytes: Gauge,
}

#[component]
impl MetricsService {
    pub fn new(
        ctx: Ctx,
        logger: LoggerRepository,
        fleet: RgwFleetRepository,
        meter: MeterRepository,
        repositories: RepositoryRepository,
        connection_metrics: ConnectionMetricsRepository,
        metric_service: MetricService,
    ) -> Self {
        let gauge = |name, description: &str| {
            metric_service.get_gauge(name, Some(MetricOptions { description: Some(description.into()) }))
        };
        Self {
            repository_size_bytes: gauge("rgw_repository_size_bytes", "Repository size in bytes"),
            repository_object_count: gauge("rgw_repository_object_count", "Number of objects in the repository"),
            connection_billable_bytes: gauge(
                "connection_billable_bytes",
                "Billable bytes rolled up per connection (min-object-size floor applied)",
            ),
            ctx,
            logger,
            fleet,
            meter,
            repositories,
            connection_metrics,
        }
    }

    pub fn cron_jobs(&self) -> Vec<CronJob> {
        vec![CronJob::new(CronJob::EVERY_5_MINUTES, self, |service| async move { service.sync().await })]
    }

    pub async fn on_application_bootstrap(&self) -> Result<()> {
        if Env::new(&self.ctx).node_env() == NodeEnv::Development {
            self.sync().await?;
        }
        Ok(())
    }

    pub async fn sync(&self) -> Result<()> {
        let repositories = match self.repositories.get_all().await {
            Ok(repositories) => repositories,
            Err(error) => {
                self.logger.error_cause(&error, "Failed to list repositories; skipping sync");
                return Ok(());
            }
        };
        let repositories = repositories.into_iter().map(|repository| (repository.id.clone(), repository)).collect();
        let clusters = match self.fleet.clusters() {
            Ok(clusters) => clusters,
            Err(error) => {
                self.logger.error_cause(&error, "Failed to load cluster topology; skipping sync");
                return Ok(());
            }
        };

        for cluster in &clusters {
            let FleetCluster { site_code, cluster_code, .. } = cluster;
            self.logger.info(&format!("Syncing from RadosGW (site {site_code}, cluster {cluster_code})..."));
            match self.sync_cluster(cluster, &repositories).await {
                Ok(count) => self.logger.info(&format!("Synced stats for {count} buckets from cluster {cluster_code}")),
                Err(error) => self
                    .logger
                    .error_cause(&error, &format!("Failed to sync metrics from RadosGW cluster {cluster_code}")),
            }
        }

        self.rollup_connections().await
    }

    async fn sync_cluster(
        &self,
        cluster: &FleetCluster,
        repositories: &IndexMap<String, RepositoryLocation>,
    ) -> Result<u64> {
        let mut buckets = cluster.rgw.get_bucket_stats();
        let mut count = 0;
        while let Some(bucket) = buckets.next().await {
            let synced = self.sync_bucket(cluster, repositories, bucket?).await;
            count += 1;
            if let Err(error) = synced {
                buckets.close();
                return Err(error);
            }
        }
        Ok(count)
    }

    async fn sync_bucket(
        &self,
        cluster: &FleetCluster,
        repositories: &IndexMap<String, RepositoryLocation>,
        stats: BucketStats,
    ) -> Result<()> {
        let FleetCluster { site_code, cluster_code, .. } = cluster;
        let BucketStats { bucket: id, bytes, objects } = stats;
        let Some(repository) = repositories.get(&id) else {
            self.logger
                .warn(&format!("RGW bucket \"{id}\" (cluster {cluster_code}) has no matching repository; skipping"));
            return Ok(());
        };
        let RepositoryLocation { site_code: site, storage_cluster_code: storage_cluster, .. } = repository;
        if site != site_code || storage_cluster != cluster_code {
            self.logger.warn(&format!(
                "RGW bucket \"{id}\" is in {site_code}/{cluster_code}, but its repository is assigned to \
                 {site}/{storage_cluster}; skipping"
            ));
            return Ok(());
        }

        let reading =
            MeterReading { size_bytes: bytes, object_count: objects, storage_cluster_code: cluster_code.clone() };
        self.meter.record(&id, reading).await?;

        let attributes = JsObject::new()
            .with("repositoryId", id)
            .with("customerId", repository.user_id.as_str())
            .with("site", site_code.as_str())
            .with("cluster", cluster_code.as_str());
        self.repository_size_bytes.record(bytes, Some(attributes.clone()));
        self.repository_object_count.record(objects, Some(attributes));
        Ok(())
    }

    async fn rollup_connections(&self) -> Result<()> {
        let rollups = self.connection_metrics.get_rollups().await?;
        let count = rollups.len();
        for ConnectionRollup { connection_id, kind, size_bytes, object_count, repository_count } in rollups {
            let billable_bytes = billable_bytes(&kind, size_bytes, object_count);
            let connection_id_label = connection_id.clone();
            let metric = ConnectionMetric { connection_id, size_bytes, object_count, billable_bytes, repository_count };
            self.connection_metrics.upsert(metric).await?;
            let attributes = JsObject::new().with("connectionId", connection_id_label).with("connectionType", kind);
            self.connection_billable_bytes.record(billable_bytes, Some(attributes));
        }
        self.logger.info(&format!("Rolled up {count} connections"));
        Ok(())
    }
}
