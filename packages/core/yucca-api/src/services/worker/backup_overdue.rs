use backups_shared::email::{EmailMessage, EmailRepository, EmailSendOptions};
use backups_shared::logger::LoggerRepository;
use component::{Callback, CronJob, Ctx, Result, component};
use emails::{
    BackupOverdueEmailProps, OverdueCause as EmailOverdueCause, OverdueRepository, RenderedEmail,
    render_backup_overdue_email,
};
use futures::future::try_join_all;
use indexmap::IndexMap;
use js_compat::JsDate;
use sha2::{Digest, Sha256};

use crate::constants::DEFAULT_BACKUP_NOTIFICATIONS;
use crate::enums::DatabaseLock;
use crate::env::Env;
use crate::repositories::database::DatabaseRepository;
use crate::repositories::email_suppression::EmailSuppressionRepository;
use crate::repositories::repository_schedule::{OverdueCandidate, RepositoryScheduleRepository};
use crate::schema::tables::email_suppression::EmailSuppressionReason;
use crate::utils::backup_schedule::{
    OverdueCause, ScheduledRepository, overdue_cause, overdue_reference, overdue_since,
};
use crate::utils::email::format_email_timestamp;
use crate::utils::js::join_url;

fn to_scheduled(candidate: &OverdueCandidate) -> ScheduledRepository {
    ScheduledRepository {
        schedules: candidate.schedules.clone(),
        grace_seconds: candidate.grace_seconds,
        overdue_grace_hours: candidate.overdue_grace_hours.unwrap_or(DEFAULT_BACKUP_NOTIFICATIONS.overdue_grace_hours),
        schedule_updated_at: candidate.schedule_updated_at,
        last_successful_backup: candidate.last_successful_backup,
        last_started: candidate.last_started,
        last_backup: candidate.last_backup,
        last_backup_status: candidate.last_backup_status,
    }
}

fn to_email_cause(cause: OverdueCause) -> EmailOverdueCause {
    match cause {
        OverdueCause::Silent { last_seen } => {
            EmailOverdueCause::Silent { last_seen: last_seen.map(format_email_timestamp) }
        }
        OverdueCause::Running { started_at } => {
            EmailOverdueCause::Running { started_at: format_email_timestamp(started_at) }
        }
        OverdueCause::Failing { failures } => EmailOverdueCause::Failing { failures },
        OverdueCause::Cancelled => EmailOverdueCause::Cancelled,
        OverdueCause::Skipped { skips } => EmailOverdueCause::Skipped { skips },
    }
}

fn announcement_key(repositories: &[OverdueCandidate]) -> String {
    let episode = |candidate: &OverdueCandidate| {
        let since = candidate.overdue_since.map_or_else(|| "undefined".into(), JsDate::to_iso_string);
        format!("{}@{since}", candidate.repository_id)
    };
    let mut episodes: Vec<String> = repositories.iter().map(episode).collect();
    episodes.sort_unstable();
    format!("backup-overdue/{}", hex::encode(Sha256::digest(episodes.join(","))))
}

fn by_connection(candidates: Vec<OverdueCandidate>) -> impl Iterator<Item = Vec<OverdueCandidate>> {
    let mut groups: IndexMap<String, Vec<OverdueCandidate>> = IndexMap::new();
    for candidate in candidates {
        groups.entry(candidate.connection_id.clone()).or_default().push(candidate);
    }
    groups.into_values()
}

#[component]
pub struct BackupOverdueService {
    ctx: Ctx,
    schedules: RepositoryScheduleRepository,
    suppressions: EmailSuppressionRepository,
    database: DatabaseRepository,
    email: EmailRepository,
    logger: LoggerRepository,
}

#[component]
impl BackupOverdueService {
    pub fn new(
        ctx: Ctx,
        schedules: RepositoryScheduleRepository,
        suppressions: EmailSuppressionRepository,
        database: DatabaseRepository,
        email: EmailRepository,
        logger: LoggerRepository,
    ) -> Self {
        Self { ctx, schedules, suppressions, database, email, logger }
    }

    pub fn cron_jobs(&self) -> Vec<CronJob> {
        vec![CronJob::new(CronJob::EVERY_10_MINUTES, self, |service| async move { service.check_schedules().await })]
    }

    pub async fn check_schedules(&self) -> Result<()> {
        let service = self.clone();
        let mark = Callback::new(move |()| {
            let service = service.clone();
            async move { service.mark_overdue(service.ctx.now()).await }
        });
        self.database.try_with_lock(DatabaseLock::BackupOverdue, mark).await
    }

    pub async fn mark_overdue(&self, now: JsDate) -> Result<()> {
        for candidate in self.schedules.get_overdue_candidates().await? {
            let repository = to_scheduled(&candidate);
            if let Some(since) = overdue_since(&self.ctx, &repository, now)? {
                self.schedules.mark_overdue(&candidate.repository_id, since, overdue_reference(&repository)).await?;
            }
        }

        if !self.email.is_enabled() {
            return Ok(());
        }

        for repositories in by_connection(self.schedules.get_unannounced_overdue().await?) {
            if let Err(error) = self.announce(&repositories).await {
                self.logger.error_cause(&error, "Failed to send missed backup email");
            }
        }
        Ok(())
    }

    async fn announce(&self, repositories: &[OverdueCandidate]) -> Result<()> {
        if self.send_overdue_email(repositories).await? {
            let ids: Vec<String> = repositories.iter().map(|candidate| candidate.repository_id.clone()).collect();
            self.schedules.mark_announced(&ids).await?;
        }
        Ok(())
    }

    async fn send_overdue_email(&self, repositories: &[OverdueCandidate]) -> Result<bool> {
        let Some(OverdueCandidate { email, connection_name, on_overdue, .. }) = repositories.first() else {
            return Ok(false);
        };
        if !on_overdue.unwrap_or(DEFAULT_BACKUP_NOTIFICATIONS.on_overdue) {
            return Ok(false);
        }

        let suppressed = self.suppressions.reasons(email).await?;
        if suppressed.contains(&EmailSuppressionReason::Bounced)
            || suppressed.contains(&EmailSuppressionReason::Complained)
        {
            return Ok(false);
        }

        let described = try_join_all(repositories.iter().map(|candidate| self.describe(candidate))).await?;
        let web_base_url = Env::new(&self.ctx).web_base_url();
        let web_url = |path| join_url(&web_base_url, path).map(|url| url.href().to_owned());
        let RenderedEmail { subject, html_body, text_body } = render_backup_overdue_email(&BackupOverdueEmailProps {
            connection_name: connection_name.clone(),
            repositories: described,
            dashboard_url: web_url("/dashboard/connections")?,
            settings_url: web_url("/dashboard/notifications")?,
        });
        let message = EmailMessage {
            to: email.clone(),
            subject,
            html_body,
            text_body,
            tag: Some("backup-overdue".into()),
            headers: None,
        };
        let options = EmailSendOptions { idempotency_key: Some(announcement_key(repositories)), signal: None };
        self.email.send(message, options).await?;
        Ok(true)
    }

    async fn describe(&self, candidate: &OverdueCandidate) -> Result<OverdueRepository> {
        let repository = to_scheduled(candidate);
        let attempts =
            self.schedules.count_attempts_since(&candidate.repository_id, overdue_reference(&repository)).await?;
        Ok(OverdueRepository {
            name: candidate.repository_name.clone(),
            last_successful_backup: repository.last_successful_backup.map(format_email_timestamp),
            cause: to_email_cause(overdue_cause(&repository, attempts)),
        })
    }
}
