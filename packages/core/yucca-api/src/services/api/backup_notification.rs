use backups_shared::email::{EmailMessage, EmailRepository, EmailSendOptions};
use backups_shared::logger::LoggerRepository;
use component::{Ctx, Error, Maybe, Model, Result, component};
use emails::{BackupOutcome, BackupStatusEmailProps, RenderedEmail, render_backup_status_email};
use futures::try_join;
use js_compat::JsDate;
use js_compat::luxon::duration_to_human;
use js_compat::numbers::round;

use crate::constants::DEFAULT_BACKUP_NOTIFICATIONS;
use crate::dto::api::auth::AuthDto;
use crate::dto::api::backup_notification::{
    BackupNotificationPreferences, BackupNotificationPreferencesUpdateDto, BackupNotificationSettingsDto,
    ConnectionBackupNotifications,
};
use crate::env::ApiEnv;
use crate::repositories::backup_notification::{
    self as preferences, BackupNotificationPreferencesUpdate, BackupNotificationRecipient,
    BackupNotificationRepository, ConnectionOverrides,
};
use crate::repositories::connection::ConnectionRepository;
use crate::repositories::email_suppression::EmailSuppressionRepository;
use crate::schema::enums::{BackupNotificationFrequency, BackupStatus};
use crate::schema::tables::email_suppression::EmailSuppressionReason;
use crate::utils::email::format_email_timestamp;
use crate::utils::js::{join_url, parse_url};

#[derive(Clone, Debug, Model)]
pub struct BackupEnd {
    pub repository_id: String,
    pub status: BackupStatus,
    #[model(undefined)]
    pub previous_status: Option<BackupStatus>,
    pub missed_backup_announced: bool,
    pub finished_at: JsDate,
    pub duration_ms: f64,
}

impl From<preferences::BackupNotificationPreferences> for BackupNotificationPreferences {
    fn from(row: preferences::BackupNotificationPreferences) -> Self {
        Self {
            on_success: row.on_success,
            on_warning: row.on_warning,
            on_failure: row.on_failure,
            frequency: row.frequency,
            on_overdue: row.on_overdue,
            overdue_grace_hours: row.overdue_grace_hours,
        }
    }
}

impl From<BackupNotificationPreferencesUpdateDto> for BackupNotificationPreferencesUpdate {
    fn from(dto: BackupNotificationPreferencesUpdateDto) -> Self {
        Self {
            on_success: dto.on_success,
            on_warning: dto.on_warning,
            on_failure: dto.on_failure,
            frequency: dto.frequency,
            on_overdue: Maybe::or_absent(dto.on_overdue),
            overdue_grace_hours: Maybe::or_absent(dto.overdue_grace_hours),
        }
    }
}

impl From<ConnectionOverrides> for ConnectionBackupNotifications {
    fn from(row: ConnectionOverrides) -> Self {
        let overridden = row.frequency.map(|frequency| BackupNotificationPreferences {
            on_success: row.on_success.unwrap_or_default(),
            on_warning: row.on_warning.unwrap_or_default(),
            on_failure: row.on_failure.unwrap_or_default(),
            frequency,
            on_overdue: row.on_overdue.unwrap_or_default(),
            overdue_grace_hours: row.overdue_grace_hours.unwrap_or_default(),
        });
        Self {
            connection_id: row.id,
            connection_name: row.name,
            connection_type: row.kind,
            reports_schedule: row.reports_schedule,
            overridden,
        }
    }
}

struct Decision {
    is_wanted: bool,
    resolves_overdue: bool,
}

fn outcome_of(status: BackupStatus) -> Option<(BackupOutcome, &'static str)> {
    match status {
        BackupStatus::Complete => Some((BackupOutcome::Success, "success")),
        BackupStatus::Warn => Some((BackupOutcome::Warning, "warning")),
        BackupStatus::Failed => Some((BackupOutcome::Failure, "failure")),
        BackupStatus::Incomplete | BackupStatus::Cancelled | BackupStatus::Skipped => None,
    }
}

fn decide(backup: &BackupEnd, outcome: BackupOutcome, recipient: &BackupNotificationRecipient) -> Decision {
    let defaults = &DEFAULT_BACKUP_NOTIFICATIONS;
    let enabled = match outcome {
        BackupOutcome::Success => recipient.on_success.unwrap_or(defaults.on_success),
        BackupOutcome::Warning => recipient.on_warning.unwrap_or(defaults.on_warning),
        BackupOutcome::Failure => recipient.on_failure.unwrap_or(defaults.on_failure),
    };
    let frequency = recipient.frequency.unwrap_or(defaults.frequency);
    let repeated =
        frequency == BackupNotificationFrequency::StatusChange && backup.previous_status == Some(backup.status);
    let resolves_overdue = backup.missed_backup_announced && recipient.on_overdue.unwrap_or(defaults.on_overdue);
    Decision { is_wanted: resolves_overdue || (enabled && !repeated), resolves_overdue }
}

fn format_duration(duration_ms: f64) -> String {
    let millis = (round(duration_ms / 1000.0) * 1000.0).max(1000.0);
    duration_to_human(millis as i64)
}

#[component]
pub struct BackupNotificationService {
    ctx: Ctx,
    notifications: BackupNotificationRepository,
    connections: ConnectionRepository,
    suppressions: EmailSuppressionRepository,
    email: EmailRepository,
    logger: LoggerRepository,
}

#[component]
impl BackupNotificationService {
    pub fn new(
        ctx: Ctx,
        notifications: BackupNotificationRepository,
        connections: ConnectionRepository,
        suppressions: EmailSuppressionRepository,
        email: EmailRepository,
        logger: LoggerRepository,
    ) -> Self {
        Self { ctx, notifications, connections, suppressions, email, logger }
    }

    pub async fn get_settings(&self, auth: &AuthDto) -> Result<BackupNotificationSettingsDto> {
        let (defaults, connections) = try_join!(
            self.notifications.get_defaults(&auth.id),
            self.notifications.get_connection_overrides(&auth.id),
        )?;
        Ok(BackupNotificationSettingsDto {
            email: auth.email.clone(),
            email_enabled: self.email.is_enabled(),
            defaults: defaults.unwrap_or(DEFAULT_BACKUP_NOTIFICATIONS).into(),
            connections: connections.into_iter().map(Into::into).collect(),
        })
    }

    pub async fn update_defaults(
        &self,
        auth: &AuthDto,
        dto: BackupNotificationPreferencesUpdateDto,
    ) -> Result<BackupNotificationSettingsDto> {
        self.notifications.save_defaults(&auth.id, dto.into()).await?;
        self.get_settings(auth).await
    }

    pub async fn update_connection(
        &self,
        auth: &AuthDto,
        connection_id: &str,
        dto: BackupNotificationPreferencesUpdateDto,
    ) -> Result<BackupNotificationSettingsDto> {
        self.ensure_connection_owned(auth, connection_id).await?;
        self.notifications.save_connection_override(connection_id, dto.into()).await?;
        self.get_settings(auth).await
    }

    pub async fn reset_connection(&self, auth: &AuthDto, connection_id: &str) -> Result<BackupNotificationSettingsDto> {
        self.ensure_connection_owned(auth, connection_id).await?;
        self.notifications.delete_connection_override(connection_id).await?;
        self.get_settings(auth).await
    }

    pub async fn notify_backup_end(&self, backup: BackupEnd) {
        if let Err(error) = self.send_backup_email(backup).await {
            self.logger.error_cause(&error, "Failed to send backup notification email");
        }
    }

    async fn send_backup_email(&self, backup: BackupEnd) -> Result<()> {
        let Some((outcome, name)) = outcome_of(backup.status).filter(|_| self.email.is_enabled()) else {
            return Ok(());
        };
        let recipient = self.notifications.get_recipient(&backup.repository_id).await?;
        let Some(recipient) = recipient.filter(|recipient| !recipient.disabled) else {
            return Ok(());
        };
        let Decision { is_wanted, resolves_overdue } = decide(&backup, outcome, &recipient);
        if !is_wanted {
            return Ok(());
        }

        let suppressed = self.suppressions.reasons(&recipient.email).await?;
        if suppressed.contains(&EmailSuppressionReason::Bounced)
            || suppressed.contains(&EmailSuppressionReason::Complained)
        {
            return Ok(());
        }

        let failed_before = matches!(backup.previous_status, Some(BackupStatus::Failed | BackupStatus::Warn));
        let RenderedEmail { subject, html_body, text_body } = render_backup_status_email(&BackupStatusEmailProps {
            outcome,
            recovered: backup.status == BackupStatus::Complete && (resolves_overdue || failed_before),
            repository_name: recipient.repository_name,
            connection_name: recipient.connection_name,
            finished_at: format_email_timestamp(backup.finished_at),
            duration: format_duration(backup.duration_ms),
            dashboard_url: self.web_url("/dashboard/backups")?,
            settings_url: self.web_url("/dashboard/notifications")?,
        });
        let message = EmailMessage {
            to: recipient.email,
            subject,
            html_body,
            text_body,
            tag: Some(format!("backup-{name}")),
            headers: None,
        };
        self.email.send(message, EmailSendOptions::default()).await
    }

    fn web_url(&self, path: &str) -> Result<String> {
        let origin = parse_url(&ApiEnv::new(&self.ctx).oidc_redirect_uri())?.origin();
        Ok(join_url(&origin, path)?.href().to_owned())
    }

    async fn ensure_connection_owned(&self, auth: &AuthDto, connection_id: &str) -> Result<()> {
        match self.connections.get_by_id(connection_id).await? {
            Some(connection) if connection.user_id == auth.id => Ok(()),
            _ => Err(Error::not_found(format!("No connection with id {connection_id}"))),
        }
    }
}
