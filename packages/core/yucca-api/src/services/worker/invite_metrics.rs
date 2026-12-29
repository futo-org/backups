use backups_shared::logger::LoggerRepository;
use component::{CronJob, Ctx, Result, component};
use futures::join;
use js_compat::JsObject;
use telemetry::{Gauge, MetricOptions, MetricService};

use crate::constants::{INVITE_SOURCES, INVITE_STATES};
use crate::env::{Env, NodeEnv};
use crate::repositories::invite_code::{InviteCodeRepository, InviteCodeUsage};
use crate::repositories::user_allowlist::UserAllowlistRepository;

#[component]
pub struct InviteMetricsService {
    ctx: Ctx,
    logger: LoggerRepository,
    allowlist: UserAllowlistRepository,
    invite_codes: InviteCodeRepository,
    beta_invites: Gauge,
    invite_code_uses: Gauge,
    invite_code_max_uses: Gauge,
}

#[component]
impl InviteMetricsService {
    pub fn new(
        ctx: Ctx,
        logger: LoggerRepository,
        allowlist: UserAllowlistRepository,
        invite_codes: InviteCodeRepository,
        metric_service: MetricService,
    ) -> Self {
        let gauge = |name, description: &str| {
            metric_service.get_gauge(name, Some(MetricOptions { description: Some(description.into()) }))
        };
        Self {
            beta_invites: gauge("beta_invites", "Beta allowlist entries by invite source and state"),
            invite_code_uses: gauge("beta_invite_code_uses", "Sign-ups through each reusable invite code"),
            invite_code_max_uses: gauge(
                "beta_invite_code_max_uses",
                "Use limit of each reusable invite code (absent when unlimited)",
            ),
            ctx,
            logger,
            allowlist,
            invite_codes,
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
        join!(self.sync_allowlist(), self.sync_invite_codes());
        Ok(())
    }

    async fn sync_allowlist(&self) {
        let counts = match self.allowlist.count_invites().await {
            Ok(counts) => counts,
            Err(error) => return self.logger.error_cause(&error, "Failed to count beta invites; skipping"),
        };
        for source in INVITE_SOURCES {
            for state in INVITE_STATES {
                let row = counts.iter().find(|row| row.source == source && row.state == state);
                let attributes = JsObject::new().with("source", source).with("state", state);
                self.beta_invites.record(row.map_or(0.0, |row| row.count), Some(attributes));
            }
        }
    }

    async fn sync_invite_codes(&self) {
        let usages = match self.invite_codes.count_uses().await {
            Ok(usages) => usages,
            Err(error) => return self.logger.error_cause(&error, "Failed to count invite code uses; skipping"),
        };
        for InviteCodeUsage { name, uses, max_uses } in usages {
            let attributes = JsObject::new().with("name", name);
            self.invite_code_uses.record(uses, Some(attributes.clone()));
            if let Some(max_uses) = max_uses {
                self.invite_code_max_uses.record(max_uses, Some(attributes));
            }
        }
    }
}
