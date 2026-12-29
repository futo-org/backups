use std::time::Duration;

use backups_shared::email::{EmailMessage, EmailRepository, EmailSendOptions};
use backups_shared::features::{self, FeatureOverride, TestingGroupScope, resolve_features};
use backups_shared::logger::LoggerRepository;
use backups_shared::storage_grant::{StorageGrant, StorageGrantMessage, StorageGrantTemplate, storage_grant_message};
use component::{AbortSignal, Ctx, Model, Promise, Result, component};
use emails::{RenderedEmail, StorageGrantAction, StorageGrantEmailProps, render_storage_grant_email};
use futures::try_join;
use js_compat::{JsDate, JsObject, JsValue};

use crate::env::Env;
use crate::repositories::email_suppression::EmailSuppressionRepository;
use crate::repositories::testing_group::{JoinedTestingGroup, TestingGroupRepository};
use crate::repositories::user::{UserFeatureOverride, UserRepository};
use crate::schema::tables::email_suppression::EmailSuppressionReason;
use crate::services::billing::BillingService;
use crate::utils::js::join_url;

const SEND_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Debug, Model, PartialEq)]
pub struct StorageGrantRecipient {
    pub id: String,
    pub email: String,
    pub disabled: bool,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct GrantedEntitlement {
    pub id: String,
    pub free_gigabytes: Option<f64>,
    pub requires_subscription: bool,
    pub keep_minimum: bool,
    pub ends_at: Option<JsDate>,
}

#[derive(Clone, Copy, Debug, Model, PartialEq, Eq)]
#[model(rename_all = "snake_case")]
pub enum StorageGrantEmailStatus {
    Queued,
    Skipped,
    Failed,
}

fn has_billing(overrides: &[UserFeatureOverride], groups: Vec<JoinedTestingGroup>) -> bool {
    let overrides: Vec<FeatureOverride<'_>> =
        overrides.iter().map(|UserFeatureOverride { flag, value }| FeatureOverride { flag, value: *value }).collect();
    let scopes: Vec<TestingGroupScope> =
        groups.into_iter().map(|JoinedTestingGroup { stage, flags, .. }| TestingGroupScope { stage, flags }).collect();
    let resolved = resolve_features(&overrides, &scopes);
    resolved.get(features::BILLING.key).and_then(JsValue::as_bool).unwrap_or(false)
}

fn to_props(message: StorageGrantMessage, action: StorageGrantAction) -> StorageGrantEmailProps {
    StorageGrantEmailProps {
        subject: message.subject.into(),
        intro: message.intro.into(),
        allowance: message.allowance,
        terms: message.terms,
        expires: message.expires,
        family_notice: message.family_notice.map(Into::into),
        note: message.note.into(),
        action,
    }
}

#[component]
pub struct StorageGrantEmailService {
    ctx: Ctx,
    billing: BillingService,
    users: UserRepository,
    groups: TestingGroupRepository,
    email: EmailRepository,
    suppressions: EmailSuppressionRepository,
    logger: LoggerRepository,
}

#[component]
impl StorageGrantEmailService {
    pub fn new(
        ctx: Ctx,
        billing: BillingService,
        users: UserRepository,
        groups: TestingGroupRepository,
        email: EmailRepository,
        suppressions: EmailSuppressionRepository,
        logger: LoggerRepository,
    ) -> Self {
        Self { ctx, billing, users, groups, email, suppressions, logger }
    }

    pub async fn send(
        &self,
        user: StorageGrantRecipient,
        entitlement: GrantedEntitlement,
        #[js(optional)] email_template: Option<&str>,
    ) -> Result<Option<StorageGrantEmailStatus>> {
        let Some(email_template) = email_template.filter(|template| !template.is_empty()) else {
            return Ok(None);
        };
        let id = entitlement.id.clone();
        let email_status = self.notify_in_time(user, entitlement, email_template).await.unwrap_or_else(|error| {
            self.logger.error_cause(&error, &format!("Failed to send storage grant email for entitlement {id}"));
            StorageGrantEmailStatus::Failed
        });
        let fields = JsObject::new()
            .with("entitlementId", id)
            .with("emailTemplate", email_template)
            .with("emailStatus", email_status.as_str());
        self.logger.info_fields(fields, Some("Storage grant notification"));
        Ok(Some(email_status))
    }

    async fn notify_in_time(
        &self,
        user: StorageGrantRecipient,
        entitlement: GrantedEntitlement,
        template: &str,
    ) -> Result<StorageGrantEmailStatus> {
        let signal = self.ctx.clock.timeout_signal(SEND_TIMEOUT);
        let is_thank_you = template == StorageGrantTemplate::ThankYou.as_str();
        let template = if is_thank_you { StorageGrantTemplate::ThankYou } else { StorageGrantTemplate::Generic };
        let (service, deadline) = (self.clone(), signal.clone());
        let notification = async move { service.notify_user(user, entitlement, template, deadline).await };
        signal.race(Promise::spawn(&self.ctx, notification)).await
    }

    async fn notify_user(
        &self,
        user: StorageGrantRecipient,
        entitlement: GrantedEntitlement,
        template: StorageGrantTemplate,
        signal: AbortSignal,
    ) -> Result<StorageGrantEmailStatus> {
        if user.disabled || !self.email.is_enabled() {
            return Ok(StorageGrantEmailStatus::Skipped);
        }
        let reasons = self.suppressions.reasons(&user.email).await?;
        if reasons.contains(&EmailSuppressionReason::Bounced) || reasons.contains(&EmailSuppressionReason::Complained) {
            return Ok(StorageGrantEmailStatus::Skipped);
        }

        let (payer_id, overrides, groups) = try_join!(
            self.billing.get_payer_id(&user.id),
            self.users.get_feature_overrides(&user.id),
            self.groups.list_for_user(&user.id),
        )?;
        let GrantedEntitlement { id, free_gigabytes, requires_subscription, keep_minimum, ends_at } = entitlement;
        let grant = StorageGrant { free_gigabytes, requires_subscription, keep_minimum, ends_at };
        let message = storage_grant_message(template, &grant, payer_id != user.id);
        let action = self.action(has_billing(&overrides, groups))?;
        let rendered = render_storage_grant_email(&to_props(message, action));
        signal.throw_if_aborted()?;
        let RenderedEmail { subject, html_body, text_body } = rendered;
        let email = EmailMessage {
            to: user.email,
            subject,
            html_body,
            text_body,
            tag: Some("billing-storage-granted".into()),
            headers: None,
        };
        let options = EmailSendOptions { idempotency_key: Some(format!("storage-grant/{id}")), signal: Some(signal) };
        self.email.send(email, options).await?;
        Ok(StorageGrantEmailStatus::Queued)
    }

    fn action(&self, has_billing: bool) -> Result<StorageGrantAction> {
        let env = Env::new(&self.ctx);
        let page = |path| join_url(&env.web_base_url(), path).map(|url| url.href().to_owned());
        let billing_url = Some(env.billing_return_url()).filter(|url| !url.is_empty());
        let (href, label) = if has_billing {
            (billing_url.map_or_else(|| page("/dashboard/billing"), Ok)?, "View billing")
        } else {
            (page("/dashboard")?, "View dashboard")
        };
        Ok(StorageGrantAction { href, label: label.into() })
    }
}
