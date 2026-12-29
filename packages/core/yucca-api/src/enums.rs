use component::{Error, FromJs, Model, Result, ToJs};
use http_server::schema::Zod;
use js_compat::JsValue;

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash)]
pub enum CookieName {
    #[model(rename = "yucca-access-token")]
    AccessToken,
    #[model(rename = "yucca-oidc-state")]
    OidcState,
    #[model(rename = "yucca-oidc-code-verifier")]
    OidcCodeVerifier,
    #[model(rename = "yucca-invite-code")]
    InviteCode,
    #[model(rename = "yucca-discord-invite")]
    DiscordInvite,
    #[model(rename = "yucca-family-invite")]
    FamilyInvite,
    #[model(rename = "yucca-redirect-path")]
    RedirectPath,
    #[model(rename = "yucca-ticket-id")]
    TicketId,
    #[model(rename = "yucca-ticket-token")]
    TicketToken,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash)]
pub enum AdminCookieName {
    #[model(rename = "yucca-admin-sub")]
    Sub,
    #[model(rename = "yucca-admin-access-token")]
    AccessToken,
    #[model(rename = "yucca-admin-oidc-state")]
    OidcState,
    #[model(rename = "yucca-admin-oidc-code-verifier")]
    OidcCodeVerifier,
    #[model(rename = "yucca-admin-cli-login")]
    CliLogin,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash)]
pub enum JwtAudience {
    #[model(rename = "yucca-admin-cli-code")]
    CliCode,
    #[model(rename = "yucca-admin-cli")]
    Cli,
    #[model(rename = "yucca-billing-ip-confirmation")]
    BillingIpConfirmation,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash)]
#[model(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum MetadataKey {
    Auth,
    Feature,
    Scope,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash, Zod)]
#[zod(id = "ApiTokenScope")]
pub enum ApiTokenScope {
    #[model(rename = "account:read")]
    AccountRead,
    #[model(rename = "repositories:read")]
    RepositoriesRead,
    #[model(rename = "repositories:write")]
    RepositoriesWrite,
    #[model(rename = "metrics:write")]
    MetricsWrite,
    #[model(rename = "connections:read")]
    ConnectionsRead,
    #[model(rename = "connections:write")]
    ConnectionsWrite,
    #[model(rename = "notifications:read")]
    NotificationsRead,
    #[model(rename = "notifications:write")]
    NotificationsWrite,
    #[model(rename = "billing:read")]
    BillingRead,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash, Zod)]
#[model(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DeviceFlowEventType {
    Start,
    Success,
    Failure,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash, Zod)]
#[model(rename_all = "SCREAMING_SNAKE_CASE")]
#[zod(id = "DeviceFlowFailureReason")]
pub enum DeviceFlowFailureReason {
    Unknown,
    FeatureNotEnabled,
    Expired,
    AccessDenied,
    UnsupportedConnectionType,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash, Zod)]
#[model(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DeviceFlowPollStatus {
    Pending,
    SlowDown,
    Success,
    Failure,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DatabaseLock {
    Migrations = 67,
    BillingJobs = 621,
    UserBilling = 926,
    BillingSubscriptionSync = 1337,
    BillingStatementSync = 150_526,
    BackupOverdue = 4242,
    BillingNotices = 1984,
    StorageOfferEmails = 1985,
    AccountDeletion = 2026,
}

impl DatabaseLock {
    pub const ALL: [Self; 9] = [
        Self::Migrations,
        Self::BillingJobs,
        Self::UserBilling,
        Self::BillingSubscriptionSync,
        Self::BillingStatementSync,
        Self::BackupOverdue,
        Self::BillingNotices,
        Self::StorageOfferEmails,
        Self::AccountDeletion,
    ];

    pub fn id(self) -> i32 {
        self as i32
    }
}

impl ToJs for DatabaseLock {
    fn to_js(&self) -> JsValue {
        self.id().into()
    }
}

impl FromJs for DatabaseLock {
    fn from_js(value: JsValue) -> Result<Self> {
        let id = value.as_f64();
        let lock = Self::ALL.into_iter().find(|lock| id == Some(f64::from(lock.id())));
        lock.ok_or_else(|| Error::type_error("expected a DatabaseLock"))
    }
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq, Hash)]
#[model(rename_all = "snake_case")]
pub enum BillingStaffAction {
    OpenProvider,
    Resync,
    CancelAtPeriodEnd,
    CancelNow,
    Reactivate,
    ResendStatement,
}
