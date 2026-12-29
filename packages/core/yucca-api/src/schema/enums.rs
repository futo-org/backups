use component::Model;
use http_server::schema::Zod;

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash)]
pub enum AuditAction {
    #[model(rename = "repository.delete")]
    DeleteRepository,
    #[model(rename = "repository.disable-worm")]
    DisableWorm,
    #[model(rename = "family.lift-wait")]
    LiftFamilyWait,
    #[model(rename = "billing.admin")]
    BillingAdmin,
    #[model(rename = "account.delete")]
    DeleteAccount,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash, Zod)]
pub enum BackupNotificationFrequency {
    #[model(rename = "every")]
    EveryBackup,
    #[model(rename = "change")]
    StatusChange,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash, Zod)]
#[zod(id = "BackupStatus")]
pub enum BackupStatus {
    Incomplete,
    Complete,
    Warn,
    Failed,
    Cancelled,
    Skipped,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash, Zod)]
#[zod(id = "TicketAction")]
pub enum TicketAction {
    #[model(rename = "repository.delete")]
    DeleteRepository,
    #[model(rename = "repository.disable-worm")]
    DisableWorm,
    #[model(rename = "connection.delete")]
    DeleteConnection,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash, Zod)]
#[model(rename_all = "snake_case")]
pub enum BillingInactiveReason {
    PaymentFailed,
    Cancelled,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash, Zod)]
pub enum BillingProviderName {
    Stripe,
    Fake,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash, Zod)]
#[model(rename_all = "snake_case")]
pub enum BillingRoute {
    ProviderMerchant,
    SelfManaged,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash, Zod)]
pub enum BillingStatus {
    New,
    Active,
    Inactive,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash, Zod)]
#[model(rename_all = "snake_case")]
pub enum BillingNoticeKind {
    CreditsLow,
    CreditsExhausted,
    AllowanceExceeded,
    Enabled,
    Reminder,
    PaymentFailed,
    PaymentPaused,
    CancellationScheduled,
    CancellationEnded,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash)]
pub enum BillingEvidenceSource {
    Customer,
    Provider,
}
