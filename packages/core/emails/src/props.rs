#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RenderedEmail {
    pub subject: String,
    pub html_body: String,
    pub text_body: String,
}

#[derive(Clone, Debug)]
pub struct InviteEmailProps {
    pub invite_code: String,
    pub invite_url: String,
}

#[derive(Clone, Debug)]
pub struct FamilyInviteEmailProps {
    pub owner_name: String,
    pub invite_url: String,
}

#[derive(Clone, Debug)]
pub struct TestingGroupAddedEmailProps {
    pub group_name: String,
    pub dashboard_url: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BackupOutcome {
    Success,
    Warning,
    Failure,
}

#[derive(Clone, Debug)]
pub struct BackupStatusEmailProps {
    pub outcome: BackupOutcome,
    pub recovered: bool,
    pub repository_name: String,
    pub connection_name: String,
    pub finished_at: String,
    pub duration: String,
    pub dashboard_url: String,
    pub settings_url: String,
}

#[derive(Clone, Debug)]
pub enum OverdueCause {
    Silent { last_seen: Option<String> },
    Running { started_at: String },
    Failing { failures: f64 },
    Cancelled,
    Skipped { skips: f64 },
}

#[derive(Clone, Debug)]
pub struct OverdueRepository {
    pub name: String,
    pub last_successful_backup: Option<String>,
    pub cause: OverdueCause,
}

#[derive(Clone, Debug)]
pub struct BackupOverdueEmailProps {
    pub connection_name: String,
    pub repositories: Vec<OverdueRepository>,
    pub dashboard_url: String,
    pub settings_url: String,
}

#[derive(Clone, Debug)]
pub struct StorageGrantAction {
    pub href: String,
    pub label: String,
}

#[derive(Clone, Debug)]
pub struct StorageGrantEmailProps {
    pub subject: String,
    pub intro: String,
    pub allowance: String,
    pub terms: String,
    pub expires: String,
    pub family_notice: Option<String>,
    pub note: String,
    pub action: StorageGrantAction,
}

#[derive(Clone, Debug)]
pub struct BillingRetention {
    pub kept_until: String,
    pub deleted_by: String,
}

#[derive(Clone, Debug)]
pub struct BillingUsage {
    pub stored_data: String,
    pub backups: f64,
    pub monthly_cost: String,
}

#[derive(Clone, Debug)]
pub struct BillingEnabledEmailProps {
    pub exceeded_gigabytes: Option<f64>,
    pub starts_at: String,
    pub started: bool,
    pub usage: Option<BillingUsage>,
    pub retention: BillingRetention,
    pub billing_url: String,
    pub backups_url: String,
}

#[derive(Clone, Debug)]
pub struct BillingReminderEmailProps {
    pub days_left: f64,
    pub starts_at: String,
    pub usage: BillingUsage,
    pub retention: BillingRetention,
    pub billing_url: String,
    pub backups_url: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BillingPaymentStage {
    Failed,
    Paused,
}

#[derive(Clone, Debug)]
pub struct BillingPaymentDetails {
    pub amount_due: String,
    pub card: Option<String>,
    pub reason: Option<String>,
    pub payment_url: Option<String>,
    pub needs_authentication: bool,
}

#[derive(Clone, Debug)]
pub struct BillingPaymentEmailProps {
    pub stage: BillingPaymentStage,
    pub pauses_on: String,
    pub payment: Option<BillingPaymentDetails>,
    pub retention: BillingRetention,
    pub billing_url: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BillingCancellationStage {
    Scheduled,
    Ended,
}

#[derive(Clone, Debug)]
pub struct BillingCancelledEmailProps {
    pub stage: BillingCancellationStage,
    pub ends_at: String,
    pub access_ends_at: Option<String>,
    pub stopped: bool,
    pub backups: f64,
    pub billable_data: String,
    pub retention: Option<BillingRetention>,
    pub billing_url: String,
}
