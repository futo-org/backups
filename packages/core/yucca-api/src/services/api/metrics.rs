use component::{Ctx, Result, component};
use js_compat::{JsDate, JsObject};
use telemetry::{Counter, Gauge, MetricOptions, MetricService};

use backups_shared::logger::LoggerRepository;

use crate::dto::api::auth::AuthDto;
use crate::dto::api::metrics::{SubmitBackupEndRequestDto, SubmitStructuredLogRequestDto, SubmitUpdateSizeRequestDto};
use crate::dto::api::pagination::CursorPaginationDto;
use crate::repositories::repository::RepositoryRepository;
use crate::repositories::repository_metrics::{RepositoryMetricsRepository, RepositoryMetricsUpdate};
use crate::repositories::repository_metrics_history::{
    NewRepositoryMetricsHistory, RepositoryHistoryOptions, RepositoryMetricsHistoryRepository,
};
use crate::repositories::repository_schedule::RepositoryScheduleRepository;
use crate::schema::enums::BackupStatus;
use crate::schema::tables::repository_metrics_history::RepositoryMetricsHistory;
use crate::services::api::backup_notification::{BackupEnd, BackupNotificationService};
use crate::utils::backup_schedule::SUCCESSFUL_BACKUP_STATUSES;
use crate::utils::pagination::{CursorPage, resolve_limit};
use crate::utils::repository::ensure_owned;

fn to_unix_seconds(date: JsDate) -> f64 {
    (date.millis() as f64 / 1000.0).floor()
}

fn describe(description: &str) -> Option<MetricOptions> {
    Some(MetricOptions { description: Some(description.into()) })
}

fn attributes(auth: &AuthDto, repository_id: &str) -> Option<JsObject> {
    Some(JsObject::new().with("user_id", auth.id.as_str()).with("repository_id", repository_id))
}

#[component]
pub struct MetricsService {
    ctx: Ctx,
    logger: LoggerRepository,
    repositories: RepositoryRepository,
    metrics: RepositoryMetricsRepository,
    history: RepositoryMetricsHistoryRepository,
    schedules: RepositoryScheduleRepository,
    notifications: BackupNotificationService,
    user_repository_size: Gauge,
    user_last_started: Gauge,
    user_backup_skipped: Counter,
    user_last_backup: Gauge,
    user_last_successful_backup: Gauge,
    user_last_backup_duration: Gauge,
}

#[component]
impl MetricsService {
    #[expect(clippy::too_many_arguments)]
    pub fn new(
        ctx: Ctx,
        logger: LoggerRepository,
        repositories: RepositoryRepository,
        metrics: RepositoryMetricsRepository,
        history: RepositoryMetricsHistoryRepository,
        schedules: RepositoryScheduleRepository,
        notifications: BackupNotificationService,
        metric_service: MetricService,
    ) -> Self {
        let gauge = |name, description| metric_service.get_gauge(name, describe(description));
        let user_repository_size = gauge("user_repository_size", "Repository size in bytes");
        let user_last_started = gauge("user_last_started", "Unix timestamp of the last backup start");
        let user_backup_skipped = metric_service.get_counter(
            "user_backup_skipped",
            describe("Scheduled backups skipped because one was already queued or running"),
        );
        Self {
            ctx,
            logger,
            repositories,
            metrics,
            history,
            schedules,
            notifications,
            user_repository_size,
            user_last_started,
            user_backup_skipped,
            user_last_backup: gauge("user_last_backup", "Unix timestamp of the last backup attempt"),
            user_last_successful_backup: gauge(
                "user_last_successful_backup",
                "Unix timestamp of the last successful backup",
            ),
            user_last_backup_duration: gauge(
                "user_last_backup_duration",
                "Duration of the last backup in milliseconds",
            ),
        }
    }

    async fn ensure_owned(&self, auth: &AuthDto, repository_id: &str) -> Result<()> {
        ensure_owned(self.repositories.find(repository_id).await?, &auth.id, repository_id).map(|_| ())
    }

    pub async fn submit_backup_start(&self, auth: &AuthDto, repository_id: &str) -> Result<()> {
        self.ensure_owned(auth, repository_id).await?;

        let now = self.ctx.now();
        let started = RepositoryMetricsUpdate {
            last_started: now.into(),
            last_backup_status: BackupStatus::Incomplete.into(),
            ..RepositoryMetricsUpdate::default()
        };
        self.metrics.save(repository_id, started).await?;

        let entry = NewRepositoryMetricsHistory {
            repository_id: repository_id.into(),
            started: now.into(),
            backup_status: BackupStatus::Incomplete.into(),
            ..NewRepositoryMetricsHistory::default()
        };
        self.history.create(entry).await?;

        self.user_last_started.record(to_unix_seconds(now), attributes(auth, repository_id));
        Ok(())
    }

    pub async fn submit_backup_end(
        &self,
        auth: &AuthDto,
        repository_id: &str,
        dto: SubmitBackupEndRequestDto,
    ) -> Result<()> {
        let SubmitBackupEndRequestDto { status, duration_ms } = dto;
        self.ensure_owned(auth, repository_id).await?;

        if status == BackupStatus::Skipped {
            let entry = NewRepositoryMetricsHistory {
                repository_id: repository_id.into(),
                backup_status: status.into(),
                ..NewRepositoryMetricsHistory::default()
            };
            self.history.create(entry).await?;
            self.user_backup_skipped.add(1.0, attributes(auth, repository_id));
            return Ok(());
        }

        let now = self.ctx.now();
        let succeeded = SUCCESSFUL_BACKUP_STATUSES.contains(&status);
        let mut finished = RepositoryMetricsUpdate {
            last_backup: now.into(),
            last_backup_duration: duration_ms.into(),
            last_backup_status: status.into(),
            ..RepositoryMetricsUpdate::default()
        };
        if succeeded {
            finished.last_successful_backup = now.into();
        }
        self.metrics.save(repository_id, finished).await?;
        let missed_backup_announced = succeeded && self.schedules.clear_overdue(repository_id).await?;

        let outcome = NewRepositoryMetricsHistory {
            repository_id: repository_id.into(),
            backup: now.into(),
            backup_status: status.into(),
            backup_duration: duration_ms.into(),
            ..NewRepositoryMetricsHistory::default()
        };
        let previous_status = self.history.record_outcome(outcome).await?;

        self.user_last_backup.record(to_unix_seconds(now), attributes(auth, repository_id));
        self.user_last_backup_duration.record(duration_ms, attributes(auth, repository_id));

        if status == BackupStatus::Complete {
            self.user_last_successful_backup.record(to_unix_seconds(now), attributes(auth, repository_id));
        }

        self.notify_in_background(BackupEnd {
            repository_id: repository_id.into(),
            status,
            previous_status,
            missed_backup_announced,
            finished_at: now,
            duration_ms,
        });
        Ok(())
    }

    /// Resend sends are rate limited per process, and the client should not wait on them.
    fn notify_in_background(&self, backup: BackupEnd) {
        let notifications = self.notifications.clone();
        self.ctx.spawn(async move { notifications.notify_backup_end(backup).await });
    }

    pub async fn submit_repository_size(
        &self,
        auth: &AuthDto,
        repository_id: &str,
        dto: SubmitUpdateSizeRequestDto,
    ) -> Result<()> {
        let SubmitUpdateSizeRequestDto { size_bytes } = dto;
        self.ensure_owned(auth, repository_id).await?;

        let measured = RepositoryMetricsUpdate { size_bytes: size_bytes.into(), ..RepositoryMetricsUpdate::default() };
        self.metrics.save(repository_id, measured).await?;
        let entry = NewRepositoryMetricsHistory {
            repository_id: repository_id.into(),
            size_bytes: size_bytes.into(),
            ..NewRepositoryMetricsHistory::default()
        };
        self.history.create(entry).await?;

        self.user_repository_size.record(size_bytes, attributes(auth, repository_id));
        Ok(())
    }

    pub fn submit_structured_log(&self, auth: &AuthDto, dto: SubmitStructuredLogRequestDto) {
        let entry = JsObject::new()
            .with("_msg", format!("[telemetry] {}", dto.summary))
            .with("customerId", auth.id.as_str())
            .with("data", dto.data);
        self.logger.info_fields(entry, None);
    }

    pub async fn list_history(
        &self,
        auth: &AuthDto,
        repository_id: &str,
        query: CursorPaginationDto,
    ) -> Result<CursorPage<RepositoryMetricsHistory>> {
        self.ensure_owned(auth, repository_id).await?;

        let options = RepositoryHistoryOptions {
            repository_id: repository_id.into(),
            cursor: query.cursor,
            limit: resolve_limit(query.limit.as_deref()),
        };
        self.history.list(options).await
    }
}
