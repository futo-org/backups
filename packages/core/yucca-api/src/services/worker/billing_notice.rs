use std::sync::OnceLock;

use backups_shared::constants::MS_PER_DAY;
use backups_shared::email::{EmailMessage, EmailRepository, EmailSendOptions};
use backups_shared::features::{self, stages_granting};
use backups_shared::logger::LoggerRepository;
use component::{Callback, CronJob, Ctx, JsMap, Promise, Result, component};
use emails::{
    BillingCancellationStage, BillingCancelledEmailProps, BillingEnabledEmailProps, BillingPaymentDetails,
    BillingPaymentEmailProps, BillingPaymentStage, BillingReminderEmailProps, BillingRetention, BillingUsage,
    RenderedEmail, StorageGrantAction, StorageGrantEmailProps, render_billing_cancelled_email,
    render_billing_enabled_email, render_billing_payment_email, render_billing_reminder_email,
    render_storage_grant_email,
};
use futures::try_join;
use indexmap::IndexSet;
use js_compat::intl::to_locale_string;
use js_compat::{JsDate, number_to_string};

use crate::constants::{
    BILLING_DELETION_DAYS, BILLING_GRACE_PERIOD_DAYS, BILLING_NOTICE_LOOKBACK_DAYS, BILLING_RETENTION_DAYS,
};
use crate::dto::billing::StorageBalance;
use crate::enums::DatabaseLock;
use crate::env::Env;
use crate::repositories::billing_account::BillingAccountRepository;
use crate::repositories::billing_notice::{BillingNoticeRepository, SentNotice, SubscriptionToNotify};
use crate::repositories::billing_provider::{
    BillingProviderRepository, ProviderCurrentPrice, ProviderPaymentFailure, ProviderPaymentFailureCard,
};
use crate::repositories::billing_subscription::BillingSubscriptionRepository;
use crate::repositories::database::DatabaseRepository;
use crate::repositories::email_audience::EmailAudienceRepository;
use crate::repositories::email_suppression::EmailSuppressionRepository;
use crate::repositories::storage_credit::{CreditPayer, StorageCreditRepository};
use crate::schema::enums::{BillingInactiveReason, BillingNoticeKind, BillingStatus};
use crate::services::billing::BillingService;
use crate::utils::billing::{due_billing_reminder, estimate_monthly_cost, has_active_subscription};
use crate::utils::email::{EmailCard, format_email_bytes, format_email_card, format_email_money, is_undeliverable};
use crate::utils::entitlement::{Entitlement, StorageAllowances, chargeable_bytes, is_covered, waives_minimum};
use crate::utils::js::link_to;
use crate::utils::usage_math::{format_utc_day, to_utc_day};

const PAYER_NOTICES: [BillingNoticeKind; 5] = [
    BillingNoticeKind::CreditsLow,
    BillingNoticeKind::CreditsExhausted,
    BillingNoticeKind::Enabled,
    BillingNoticeKind::Reminder,
    BillingNoticeKind::AllowanceExceeded,
];

const CREDIT_NOTICE_DAYS: i64 = 7;

const SUBSCRIPTION_NOTICES: [BillingNoticeKind; 4] = [
    BillingNoticeKind::PaymentFailed,
    BillingNoticeKind::PaymentPaused,
    BillingNoticeKind::CancellationScheduled,
    BillingNoticeKind::CancellationEnded,
];

struct Recipient<'a> {
    user_id: &'a str,
    email: &'a str,
}

struct Notice {
    kind: BillingNoticeKind,
    reference: String,
    content: Content,
}

enum Content {
    Enabled(BillingEnabledEmailProps),
    Reminder(BillingReminderEmailProps),
    Payment { stage: BillingPaymentStage, pauses_on: JsDate, provider_subscription_id: String },
    Cancellation { stage: BillingCancellationStage, ends_at: JsDate },
    Credits { available: f64, state: CreditsState, subscribed: bool },
}

enum CreditsState {
    Paused,
    Expiring { available: f64, ends_at: JsDate },
    Low,
}

struct Payer<'a> {
    recipient: Recipient<'a>,
    notices: Vec<&'a SentNotice>,
    grant: Option<&'a Entitlement>,
    exceeded: Option<&'a Entitlement>,
}

struct Usage {
    stored_bytes: f64,
    shown: BillingUsage,
}

struct CurrentPrice {
    provider: BillingProviderRepository,
    asked: OnceLock<Promise<ProviderCurrentPrice>>,
}

impl CurrentPrice {
    async fn get(&self) -> Result<ProviderCurrentPrice> {
        let ask = || {
            let provider = self.provider.clone();
            Promise::new(async move { provider.get_current_price(None).await })
        };
        self.asked.get_or_init(ask).clone().await
    }
}

fn notice_key(user_id: &str, kind: BillingNoticeKind, reference: &str) -> String {
    format!("{user_id}/{}/{reference}", kind.as_str())
}

fn retention_from(unpaid_from: JsDate) -> BillingRetention {
    BillingRetention {
        kept_until: format_utc_day(unpaid_from.plus_days(BILLING_RETENTION_DAYS)),
        deleted_by: format_utc_day(unpaid_from.plus_days(BILLING_DELETION_DAYS)),
    }
}

fn was_sent(notices: &[&SentNotice], kind: BillingNoticeKind, reference: &str) -> bool {
    notices.iter().any(|notice| notice.kind == kind && notice.reference == reference)
}

#[component]
pub struct BillingNoticeService {
    ctx: Ctx,
    credits: StorageCreditRepository,
    notices: BillingNoticeRepository,
    audience: EmailAudienceRepository,
    billing_accounts: BillingAccountRepository,
    billing: BillingService,
    subscriptions: BillingSubscriptionRepository,
    provider: BillingProviderRepository,
    suppressions: EmailSuppressionRepository,
    database: DatabaseRepository,
    email: EmailRepository,
    logger: LoggerRepository,
}

#[component]
impl BillingNoticeService {
    #[allow(clippy::too_many_arguments, reason = "the constructor of the original")]
    pub fn new(
        ctx: Ctx,
        credits: StorageCreditRepository,
        notices: BillingNoticeRepository,
        audience: EmailAudienceRepository,
        billing_accounts: BillingAccountRepository,
        billing: BillingService,
        subscriptions: BillingSubscriptionRepository,
        provider: BillingProviderRepository,
        suppressions: EmailSuppressionRepository,
        database: DatabaseRepository,
        email: EmailRepository,
        logger: LoggerRepository,
    ) -> Self {
        Self {
            ctx,
            credits,
            notices,
            audience,
            billing_accounts,
            billing,
            subscriptions,
            provider,
            suppressions,
            database,
            email,
            logger,
        }
    }

    pub fn cron_jobs(&self) -> Vec<CronJob> {
        vec![CronJob::new(CronJob::EVERY_10_MINUTES, self, |service| async move { service.send_notices().await })]
    }

    pub async fn send_notices(&self) -> Result<()> {
        if !self.provider.is_enabled() || !self.email.is_enabled() {
            return Ok(());
        }
        let notify = Callback::on(self, |service| async move { service.notify(service.ctx.now()).await });
        self.database.try_with_lock(DatabaseLock::BillingNotices, notify).await
    }

    pub async fn notify(&self, now: JsDate) -> Result<()> {
        let credit_payers = self.credits.payers().await?;
        self.notify_payers(now, &credit_payers).await?;
        self.notify_subscribers(now, &credit_payers).await
    }

    fn web_url(&self, path: &str) -> Result<String> {
        link_to(&Env::new(&self.ctx).web_base_url(), path)
    }

    fn billing_url(&self) -> Result<String> {
        let url = Env::new(&self.ctx).billing_return_url();
        if url.is_empty() { self.web_url("/dashboard/billing") } else { Ok(url) }
    }

    async fn notify_payers(&self, now: JsDate, credit_payers: &JsMap<String, CreditPayer>) -> Result<()> {
        let Some(starts_at) = Env::new(&self.ctx).billing_starts_at() else {
            return Ok(());
        };

        let flag = features::BILLING;
        let stages: Vec<String> =
            stages_granting(flag.stage.as_str()).iter().map(|stage| (*stage).to_owned()).collect();
        let users = self.audience.users_with_flag(flag.key, flag.default, &stages, false).await?;
        let family_members = self.billing_accounts.get_family_member_ids().await?;
        let sent = self.notices.get_notices(&PAYER_NOTICES).await?;
        let price = CurrentPrice { provider: self.provider.clone(), asked: OnceLock::new() };

        let known = users.iter().filter_map(|user| {
            let user_id = user.user_id.as_deref().filter(|id| !id.is_empty())?;
            Some(Recipient { user_id, email: &user.email })
        });
        let recipients: Vec<Recipient<'_>> = known.collect();
        let ids: Vec<String> = recipients.iter().map(|recipient| recipient.user_id.to_owned()).collect();
        let grants = self.billing.get_current_entitlements(&ids, now, None).await?;

        for recipient in recipients {
            let user_id = recipient.user_id;
            if family_members.contains(user_id) {
                continue;
            }
            let allowances = grants.get(user_id);
            let without_subscription = allowances.and_then(|allowances| allowances.without_subscription.as_ref());
            if is_covered(without_subscription) {
                continue;
            }
            let subscriber_only = allowances.and_then(|allowances| allowances.subscriber_only.as_ref());
            let payer = Payer {
                recipient,
                notices: sent.iter().filter(|notice| notice.user_id == user_id).collect(),
                grant: subscriber_only.or(without_subscription),
                exceeded: without_subscription.filter(|allowance| allowance.over_quota == Some(true)),
            };
            let has_credits = credit_payers.contains_key(user_id);
            if let Err(error) = self.notify_user(&payer, has_credits, starts_at, now, &price).await {
                self.logger.error_cause(&error, &format!("Failed to send a billing notice to user {user_id}"));
            }
        }
        Ok(())
    }

    async fn notify_user(
        &self,
        payer: &Payer<'_>,
        has_credits: bool,
        starts_at: JsDate,
        now: JsDate,
        price: &CurrentPrice,
    ) -> Result<()> {
        if has_credits && self.notify_credits(&payer.recipient, &payer.notices, now).await? {
            return Ok(());
        }
        self.notify_payer(payer, starts_at, now, price).await
    }

    async fn notify_credits(&self, recipient: &Recipient<'_>, sent: &[&SentNotice], now: JsDate) -> Result<bool> {
        let user_id = recipient.user_id;
        let Some(balance) = self.billing.get_credit_balance(user_id, now, None).await? else {
            return Ok(false);
        };
        let subscription = self.subscriptions.get_latest_subscription_by_user(user_id).await?;
        let subscribed = has_active_subscription(subscription.as_ref());
        let is_payment_failing = subscription.is_some_and(|subscription| subscription.payment_failed_at.is_some());
        let started = Env::new(&self.ctx).billing_starts_at().is_some_and(|starts_at| now >= starts_at);
        let paused = !balance.access
            && !subscribed
            && !is_payment_failing
            && started
            && self.billing_accounts.sum_billable_bytes(user_id).await? > 0.0;
        if let Some((kind, reference, state)) = due_credit_notice(&balance, paused, now)
            && !was_sent(sent, kind, &reference)
        {
            let content = Content::Credits { available: balance.available, state, subscribed };
            self.send(now, recipient, Notice { kind, reference, content }).await?;
        }
        Ok(balance.access || paused)
    }

    async fn notify_payer(
        &self,
        payer: &Payer<'_>,
        starts_at: JsDate,
        now: JsDate,
        price: &CurrentPrice,
    ) -> Result<()> {
        let Payer { recipient, notices, grant, exceeded } = payer;
        let user_id = recipient.user_id;
        let subscription = self.subscriptions.get_latest_subscription_by_user(user_id).await?;
        let subscribed = has_active_subscription(subscription.as_ref());
        let enabled_props = |started, exceeded_gigabytes| BillingEnabledEmailProps {
            exceeded_gigabytes,
            starts_at: format_utc_day(starts_at),
            started,
            usage: None,
            retention: retention_from(starts_at.max(now)),
            billing_url: String::new(),
            backups_url: String::new(),
        };
        let (billing_url, backups_url) = (self.billing_url()?, self.web_url("/dashboard/backups")?);
        let is_payment_failing = subscription.is_some_and(|subscription| subscription.payment_failed_at.is_some());

        if let Some(exceeded) = exceeded.filter(|_| starts_at <= now && !subscribed && !is_payment_failing) {
            let kind = BillingNoticeKind::AllowanceExceeded;
            let gigabytes = exceeded.free_gigabytes.map_or_else(|| "undefined".into(), number_to_string);
            let until = exceeded.ends_at.map_or_else(|| "permanent".into(), JsDate::to_iso_string);
            let reference = format!("{gigabytes}:{until}");
            if was_sent(notices, kind, &reference) {
                return Ok(());
            }
            let usage = self.get_usage(user_id, price, *grant).await?;
            if usage.shown.backups > 0.0 {
                let props = BillingEnabledEmailProps {
                    usage: Some(usage.shown),
                    billing_url,
                    backups_url,
                    ..enabled_props(true, exceeded.free_gigabytes)
                };
                self.send(now, recipient, Notice { kind, reference, content: Content::Enabled(props) }).await?;
            }
            return Ok(());
        }

        let Some(enabled) = notices.iter().find(|notice| notice.kind == BillingNoticeKind::Enabled) else {
            let (kind, reference) = (BillingNoticeKind::Enabled, features::BILLING.key);
            if subscribed {
                return self.notices.record(user_id, kind, reference, now).await;
            }
            let usage = self.get_usage(user_id, price, *grant).await?.shown;
            let props = BillingEnabledEmailProps {
                usage: Some(usage).filter(|usage| usage.backups > 0.0),
                billing_url,
                backups_url,
                ..enabled_props(starts_at <= now, None)
            };
            let notice = Notice { kind, reference: reference.into(), content: Content::Enabled(props) };
            return self.send(now, recipient, notice).await;
        };

        if subscribed {
            return Ok(());
        }
        let Some(window) = due_billing_reminder(starts_at, enabled.created_at, now) else {
            return Ok(());
        };
        let kind = BillingNoticeKind::Reminder;
        let reference = format!("{}:{window}", to_utc_day(starts_at));
        if was_sent(notices, kind, &reference) {
            return Ok(());
        }

        let usage = self.get_usage(user_id, price, *grant).await?;
        if usage.stored_bytes == 0.0 {
            return Ok(());
        }
        let props = BillingReminderEmailProps {
            days_left: (starts_at.millis() - now.millis()).div_euclid(MS_PER_DAY) as f64,
            starts_at: format_utc_day(starts_at),
            usage: usage.shown,
            retention: retention_from(starts_at.max(now)),
            billing_url,
            backups_url,
        };
        self.send(now, recipient, Notice { kind, reference, content: Content::Reminder(props) }).await
    }

    async fn notify_subscribers(&self, now: JsDate, credit_payers: &JsMap<String, CreditPayer>) -> Result<()> {
        let since = now.plus_days(-BILLING_NOTICE_LOOKBACK_DAYS);
        let subscriptions = self.notices.get_subscriptions_to_notify(since).await?;
        let notices = self.notices.get_notices(&SUBSCRIPTION_NOTICES).await?;
        let to_key = |notice: &SentNotice| notice_key(&notice.user_id, notice.kind, &notice.reference);
        let sent: IndexSet<String> = notices.iter().map(to_key).collect();

        let ids: Vec<String> = subscriptions.iter().map(|subscription| subscription.user_id.clone()).collect();
        let grants = self.billing.get_current_entitlements(&ids, now, None).await?;

        for subscription in &subscriptions {
            let SubscriptionToNotify { id, user_id, email, .. } = subscription;
            let allowances: Option<&StorageAllowances> = grants.get(user_id);
            if is_covered(allowances.and_then(|allowances| allowances.without_subscription.as_ref())) {
                continue;
            }
            let has_credits = credit_payers.contains_key(user_id);
            let covered = has_credits && self.billing.has_credit_access(user_id, Some(now)).await?;
            self.billing_url()?;
            for notice in subscription_notices(subscription, now) {
                if covered && matches!(notice.content, Content::Cancellation { .. }) {
                    continue;
                }
                if sent.contains(&notice_key(user_id, notice.kind, &notice.reference)) {
                    continue;
                }
                if let Err(error) = self.send(now, &Recipient { user_id, email }, notice).await {
                    let message = format!("Failed to send a billing notice for subscription {id}");
                    self.logger.error_cause(&error, &message);
                }
            }
        }
        Ok(())
    }

    async fn get_payment_details(&self, provider_subscription_id: &str) -> Result<Option<BillingPaymentDetails>> {
        let failure = match self.provider.get_payment_failure(provider_subscription_id).await {
            Ok(failure) => failure,
            Err(error) => {
                let message =
                    format!("Sending the payment email for {provider_subscription_id} without its payment details");
                self.logger.error_cause(&error, &message);
                return Ok(None);
            }
        };
        let Some(failure) = failure else {
            return Ok(None);
        };
        let ProviderPaymentFailure { amount_due, currency, payment_url, card, reason, needs_authentication } = failure;
        let describe = |ProviderPaymentFailureCard { brand, last4 }| format_email_card(&EmailCard { brand, last4 });
        Ok(Some(BillingPaymentDetails {
            amount_due: format_email_money(amount_due, &currency)?,
            card: card.map(describe),
            reason,
            payment_url,
            needs_authentication,
        }))
    }

    async fn get_usage(&self, owner_id: &str, price: &CurrentPrice, grant: Option<&Entitlement>) -> Result<Usage> {
        let (stored_bytes, billable_bytes, backups) = try_join!(
            self.billing_accounts.sum_stored_bytes(owner_id),
            self.billing_accounts.sum_billable_bytes(owner_id),
            self.billing_accounts.count_backups(owner_id),
        )?;
        let ProviderCurrentPrice { per_terabyte_month, currency } = price.get().await?;
        let monthly_cost = if waives_minimum(billable_bytes, grant) {
            0.0
        } else {
            estimate_monthly_cost(&self.ctx, chargeable_bytes(billable_bytes, grant), &per_terabyte_month)
        };
        let shown = BillingUsage {
            stored_data: format_email_bytes(stored_bytes),
            backups,
            monthly_cost: format_email_money(monthly_cost, &currency)?,
        };
        Ok(Usage { stored_bytes, shown })
    }

    async fn render(&self, now: JsDate, user_id: &str, content: Content) -> Result<RenderedEmail> {
        match content {
            Content::Enabled(props) => Ok(render_billing_enabled_email(&props)),
            Content::Reminder(props) => Ok(render_billing_reminder_email(&props)),
            Content::Payment { stage, pauses_on, provider_subscription_id } => {
                let billing_url = self.billing_url()?;
                Ok(render_billing_payment_email(&BillingPaymentEmailProps {
                    stage,
                    pauses_on: format_utc_day(pauses_on),
                    payment: self.get_payment_details(&provider_subscription_id).await?,
                    retention: retention_from(pauses_on),
                    billing_url,
                }))
            }
            Content::Credits { available, state, subscribed } => {
                let href = self.billing_url()?;
                let action = StorageGrantAction { href, label: "View billing".into() };
                Ok(render_storage_grant_email(&credits_props(available, &state, subscribed, action)))
            }
            Content::Cancellation { stage, ends_at } => self.render_cancellation(now, user_id, stage, ends_at).await,
        }
    }

    async fn render_cancellation(
        &self,
        now: JsDate,
        user_id: &str,
        stage: BillingCancellationStage,
        ends_at: JsDate,
    ) -> Result<RenderedEmail> {
        let billing_url = self.billing_url()?;
        let access_ends_at = Env::new(&self.ctx).billing_starts_at().map(|starts_at| starts_at.max(ends_at));
        let (backups, billable_bytes) = try_join!(
            self.billing_accounts.count_backups(user_id),
            self.billing_accounts.sum_billable_bytes(user_id),
        )?;
        Ok(render_billing_cancelled_email(&BillingCancelledEmailProps {
            stage,
            ends_at: format_utc_day(ends_at),
            access_ends_at: access_ends_at.map(format_utc_day),
            stopped: access_ends_at.is_some_and(|access_ends_at| access_ends_at <= now),
            backups,
            billable_data: format_email_bytes(billable_bytes),
            retention: access_ends_at.map(retention_from),
            billing_url,
        }))
    }

    async fn send(&self, now: JsDate, recipient: &Recipient<'_>, notice: Notice) -> Result<()> {
        let Recipient { user_id, email } = *recipient;
        let Notice { kind, reference, content } = notice;
        let suppressed = self.suppressions.reasons(email).await?;
        if is_undeliverable(&suppressed) {
            return Ok(());
        }

        let RenderedEmail { subject, html_body, text_body } = self.render(now, user_id, content).await?;
        let message = EmailMessage {
            to: email.into(),
            subject,
            html_body,
            text_body,
            tag: Some(format!("billing-{}", kind.as_str().replace('_', "-"))),
            headers: None,
        };
        let idempotency_key = Some(format!("billing-notice/{}", notice_key(user_id, kind, &reference)));
        self.email.send(message, EmailSendOptions { idempotency_key, signal: None }).await?;
        self.notices.record(user_id, kind, &reference, now).await
    }
}

fn due_credit_notice(
    balance: &StorageBalance,
    paused: bool,
    now: JsDate,
) -> Option<(BillingNoticeKind, String, CreditsState)> {
    let latest_id = || {
        let latest = balance.history.iter().rev().max_by_key(|lot| lot.created_at);
        latest.map(|lot| lot.id.clone()).unwrap_or_default()
    };
    if paused {
        return Some((BillingNoticeKind::CreditsExhausted, latest_id(), CreditsState::Paused));
    }
    let soon = now.plus_days(CREDIT_NOTICE_DAYS);
    let expiring = balance.history.iter().filter(|lot| lot.available > 0.0).find_map(|lot| {
        let ends_at = lot.ends_at.filter(|ends_at| *ends_at <= soon)?;
        Some((lot.id.clone(), CreditsState::Expiring { available: lot.available, ends_at }))
    });
    if let Some((id, state)) = expiring {
        return Some((BillingNoticeKind::CreditsLow, id, state));
    }
    let period_end = balance.period_end.filter(|period_end| *period_end <= soon)?;
    let is_low = balance.access && balance.available < balance.minimum;
    is_low.then(|| (BillingNoticeKind::CreditsLow, period_end.to_iso_string(), CreditsState::Low))
}

fn credits_props(
    available: f64,
    state: &CreditsState,
    subscribed: bool,
    action: StorageGrantAction,
) -> StorageGrantEmailProps {
    let gigabyte_months = |megabyte_months: f64| to_locale_string(megabyte_months / 1000.0);
    let title = match state {
        CreditsState::Paused => "Storage credits cannot cover your backups",
        CreditsState::Expiring { .. } => "Storage credits expire soon",
        CreditsState::Low => "Storage credits are running low",
    };
    let terms = match state {
        CreditsState::Paused => "New backups and restores are paused. Add enough credits or subscribe to resume.",
        _ => {
            "Credits already applied to this period stay in effect. A new month with stored data needs at least 500 \
             GB-months."
        }
    };
    let expires = match state {
        CreditsState::Expiring { available, ends_at } => {
            format!("{} GB-months expire on {} UTC.", gigabyte_months(*available), format_utc_day(*ends_at))
        }
        _ => String::new(),
    };
    let note = match subscribed {
        true => "Your subscription covers usage beyond your credits.",
        false => "We will never start a subscription automatically.",
    };
    StorageGrantEmailProps {
        subject: title.into(),
        intro: title.into(),
        allowance: format!("{} GB-months available", gigabyte_months(available)),
        terms: terms.into(),
        expires,
        family_notice: None,
        note: note.into(),
        action,
    }
}

fn subscription_notices(subscription: &SubscriptionToNotify, now: JsDate) -> Vec<Notice> {
    let SubscriptionToNotify { id, provider_subscription_id, status, inactive_reason, .. } = subscription;
    let at = |moment: JsDate| format!("{id}:{}", moment.to_iso_string());
    let cancellation = |stage, ends_at| Content::Cancellation { stage, ends_at };
    let payment = |stage, pauses_on| Content::Payment {
        stage,
        pauses_on,
        provider_subscription_id: provider_subscription_id.clone(),
    };

    if let Some(ended_at) = subscription.ended_at {
        let was_cancelled = *inactive_reason == Some(BillingInactiveReason::Cancelled) && subscription.was_active;
        let notice = Notice {
            kind: BillingNoticeKind::CancellationEnded,
            reference: id.clone(),
            content: cancellation(BillingCancellationStage::Ended, ended_at),
        };
        return Vec::from_iter(was_cancelled.then_some(notice));
    }

    let is_active = *status == BillingStatus::Active;
    let is_paused =
        *status == BillingStatus::Inactive && *inactive_reason == Some(BillingInactiveReason::PaymentFailed);
    let failed = subscription.payment_failed_at.filter(|_| is_active).map(|failed_at| Notice {
        kind: BillingNoticeKind::PaymentFailed,
        reference: at(failed_at),
        content: payment(BillingPaymentStage::Failed, failed_at.plus_days(BILLING_GRACE_PERIOD_DAYS)),
    });
    let recently = now.plus_days(-BILLING_NOTICE_LOOKBACK_DAYS);
    let paused = subscription.inactive_since.filter(|since| is_paused && *since >= recently).map(|since| Notice {
        kind: BillingNoticeKind::PaymentPaused,
        reference: at(since),
        content: payment(BillingPaymentStage::Paused, since),
    });
    let scheduled = subscription.cancel_at.filter(|cancel_at| is_active && *cancel_at > now).map(|cancel_at| Notice {
        kind: BillingNoticeKind::CancellationScheduled,
        reference: at(cancel_at),
        content: cancellation(BillingCancellationStage::Scheduled, cancel_at),
    });
    [failed, paused, scheduled].into_iter().flatten().collect()
}
