use backups_shared::logger::LoggerRepository;
use bytes::Bytes;
use component::{Ctx, Error, Maybe, Result, component};
use js_compat::{JsDate, JsObject};

use crate::constants::PAID_AT_BACKFILL_LIMIT;
use crate::enums::DatabaseLock;
use crate::repositories::billing_customer::{BillingCustomerRepository, NewBillingCustomer};
use crate::repositories::billing_provider::{
    BillingProviderRepository, INVALID_PROVIDER_EVENT_ERROR, ProviderEvent, ProviderInvoice, ProviderSubscription,
};
use crate::repositories::billing_subscription::{
    BillingSubscriptionRepository, NewBillingProviderEvent, NewBillingStatement, NewBillingStatusChange,
};
use crate::repositories::database::DatabaseRepository;
use crate::repositories::user::UserRepository;
use crate::schema::enums::{BillingInactiveReason, BillingProviderName, BillingRoute, BillingStatus};
use crate::schema::tables::billing_customer::BillingCustomer;
use crate::services::billing::BillingService;
use crate::types::billing::{BillingSubscription, BillingSubscriptionState};
use crate::utils::billing::{is_open, is_payment_failed, route_for_country};

const UNIQUE_VIOLATION: &str = "23505";
const DRAFT: &str = "draft";

fn next_state(
    provider: BillingProviderName,
    remote: ProviderSubscription,
    existing: Option<&BillingSubscription>,
    synced_at: JsDate,
) -> BillingSubscriptionState {
    let stays_inactive = remote.payment_failing && is_payment_failed(existing);
    let (status, inactive_reason) = if stays_inactive {
        (BillingStatus::Inactive, Some(BillingInactiveReason::PaymentFailed))
    } else {
        (remote.status, remote.inactive_reason)
    };
    let failed_before = existing.and_then(|existing| existing.payment_failed_at);
    let payment_failed_at = remote.payment_failing.then(|| failed_before.unwrap_or(synced_at));
    BillingSubscriptionState {
        billing_customer_id: Maybe::Absent,
        provider,
        provider_subscription_id: remote.provider_subscription_id,
        provider_price_id: remote.provider_price_id,
        route: remote.route,
        status,
        currency: remote.currency,
        started_at: remote.started_at,
        current_period_start: remote.current_period_start,
        current_period_end: remote.current_period_end,
        cancel_at: Maybe::or_null(remote.cancel_at),
        ended_at: Maybe::or_null(remote.ended_at),
        inactive_reason: Maybe::or_null(inactive_reason),
        billing_country: Maybe::or_null(remote.billing_country),
        payment_failed_at: Maybe::or_null(payment_failed_at),
        synced_at,
    }
}

fn non_empty(text: Option<String>) -> Option<String> {
    text.filter(|text| !text.is_empty())
}

#[component]
pub struct BillingSubscriptionService {
    ctx: Ctx,
    billing: BillingService,
    customers: BillingCustomerRepository,
    subscriptions: BillingSubscriptionRepository,
    provider: BillingProviderRepository,
    database: DatabaseRepository,
    users: UserRepository,
    logger: LoggerRepository,
}

#[component]
impl BillingSubscriptionService {
    #[expect(clippy::too_many_arguments)]
    pub fn new(
        ctx: Ctx,
        billing: BillingService,
        customers: BillingCustomerRepository,
        subscriptions: BillingSubscriptionRepository,
        provider: BillingProviderRepository,
        database: DatabaseRepository,
        users: UserRepository,
        logger: LoggerRepository,
    ) -> Self {
        Self { ctx, billing, customers, subscriptions, provider, database, users, logger }
    }

    pub async fn handle_provider_event(&self, raw_body: Option<Bytes>, headers: JsObject) -> Result<()> {
        self.billing.ensure_enabled()?;
        let event = self.parse_event(raw_body.unwrap_or_default(), headers)?;
        let ProviderEvent { id, kind, occurred_at, subscription_id, invoice_id, problem } = event;
        if self.subscriptions.get_provider_event(self.provider.name(), &id).await?.is_some() {
            return Ok(());
        }
        if let Some(problem) = non_empty(problem) {
            self.logger.error(&problem);
        }

        let (subscription_id, invoice_id) = (non_empty(subscription_id), non_empty(invoice_id));
        if subscription_id.is_none() && invoice_id.is_none() {
            let provider = self.provider.name().as_str();
            self.logger.info(&format!("Ignored {provider} event {id} ({kind}): nothing to apply"));
        }
        let from_subscription = match subscription_id {
            Some(subscription_id) => self.sync_subscription(&subscription_id, &kind).await?,
            None => None,
        };
        let from_statement = match invoice_id {
            Some(invoice_id) => self.sync_statement(&invoice_id).await?,
            None => None,
        };

        let event = NewBillingProviderEvent {
            provider: self.provider.name(),
            provider_event_id: id,
            kind,
            occurred_at,
            billing_subscription_id: from_statement.or(from_subscription).map(|subscription| subscription.id),
        };
        self.subscriptions.create_provider_event(event).await
    }

    fn parse_event(&self, raw_body: Bytes, headers: JsObject) -> Result<ProviderEvent> {
        self.provider.parse_event(raw_body, headers).map_err(|error| {
            if !error.is_instance_of(INVALID_PROVIDER_EVENT_ERROR) {
                return error;
            }
            let provider = self.provider.name().as_str();
            self.logger.warn(&format!("Rejected a {provider} event: {}", error.message()));
            Error::bad_request("Invalid event signature")
        })
    }

    pub async fn sync_subscription(
        &self,
        provider_subscription_id: &str,
        reason: &str,
    ) -> Result<Option<BillingSubscription>> {
        let (service, id, reason) = (self.clone(), provider_subscription_id.to_owned(), reason.to_owned());
        let sync = move || {
            let (service, id, reason) = (service.clone(), id.clone(), reason.clone());
            async move { service.sync_locked_subscription(&id, reason).await }
        };
        self.database.with_key(DatabaseLock::BillingSubscriptionSync, provider_subscription_id, sync).await
    }

    async fn sync_locked_subscription(&self, id: &str, reason: String) -> Result<Option<BillingSubscription>> {
        let Some(remote) = self.provider.get_subscription(id).await? else {
            let provider = self.provider.name().as_str();
            self.logger.info(&format!(
                "Ignoring subscription {id}: it is for another product, or {provider} no longer has it"
            ));
            return Ok(None);
        };
        let Some(customer) = self.get_customer(&remote.provider_customer_id, remote.sub.as_deref()).await? else {
            self.logger.warn(&format!("Ignoring subscription {id}: its customer is not linked to an account"));
            return Ok(None);
        };
        self.warn_about_country(id, &remote);

        match self.save_subscription(id, remote, &customer.id, reason).await {
            Err(error) if error.code() == Some(UNIQUE_VIOLATION) => {
                self.logger.error(&format!(
                    "Subscription {id} needs review: customer {} already has an open subscription",
                    customer.id
                ));
                Ok(None)
            }
            saved => saved.map(Some),
        }
    }

    fn warn_about_country(&self, id: &str, remote: &ProviderSubscription) {
        let country = remote.billing_country.as_deref();
        let is_billed_in_its_country =
            country.is_some_and(|country| route_for_country(&self.ctx, country) == Some(remote.route));
        if remote.ended_at.is_none() && remote.route == BillingRoute::SelfManaged && !is_billed_in_its_country {
            self.logger.warn(&format!(
                "Subscription {id} needs billing country review: {} is not a self-payment country",
                country.unwrap_or("null")
            ));
        }
    }

    async fn save_subscription(
        &self,
        id: &str,
        remote: ProviderSubscription,
        customer_id: &str,
        reason: String,
    ) -> Result<BillingSubscription> {
        let (service, id, customer_id) = (self.clone(), id.to_owned(), customer_id.to_owned());
        let save = move |subscriptions| {
            let (service, id, customer_id) = (service.clone(), id.clone(), customer_id.clone());
            let (remote, reason) = (remote.clone(), reason.clone());
            async move { service.save_within(subscriptions, &id, remote, customer_id, reason).await }
        };
        self.subscriptions.transact(save).await
    }

    async fn save_within(
        &self,
        subscriptions: BillingSubscriptionRepository,
        id: &str,
        remote: ProviderSubscription,
        customer_id: String,
        reason: String,
    ) -> Result<BillingSubscription> {
        let existing = subscriptions.get_subscription_for_update(self.provider.name(), id).await?;
        let next = next_state(self.provider.name(), remote, existing.as_ref(), self.ctx.now());
        let saved = match &existing {
            Some(existing) => subscriptions.update_subscription(&existing.id, next).await?,
            None => {
                let billing_customer_id = Maybe::Value(customer_id);
                subscriptions.create_subscription(BillingSubscriptionState { billing_customer_id, ..next }).await?
            }
        };
        let from_status = existing.map(|existing| existing.status);
        if from_status != Some(saved.status) {
            let change = NewBillingStatusChange {
                billing_subscription_id: saved.id.clone(),
                from_status,
                to_status: saved.status,
                reason,
            };
            subscriptions.create_status_change(change).await?;
        }
        Ok(saved)
    }

    pub async fn cancel(&self, user_id: &str) -> Result<()> {
        self.billing.ensure_enabled()?;
        let subscription = self.subscriptions.get_latest_subscription_by_user(user_id).await?;
        let Some(open) = subscription.filter(|subscription| is_open(Some(subscription))) else {
            return Err(Error::conflict("You have no subscription to cancel"));
        };
        self.provider.cancel(&open.provider_subscription_id).await?;
        self.sync_subscription(&open.provider_subscription_id, "customer scheduled cancellation").await.map(drop)
    }

    pub async fn keep(&self, user_id: &str) -> Result<()> {
        self.billing.ensure_enabled()?;
        let subscription = self.subscriptions.get_latest_subscription_by_user(user_id).await?;
        let is_ending = |subscription: &BillingSubscription| {
            is_open(Some(subscription)) && subscription.cancel_at.is_some_and(|cancel_at| cancel_at > self.ctx.now())
        };
        let Some(ending) = subscription.filter(is_ending) else {
            return Err(Error::conflict("There is no scheduled cancellation to undo"));
        };
        self.provider.reactivate(&ending.provider_subscription_id).await?;
        self.sync_subscription(&ending.provider_subscription_id, "scheduled cancellation undone").await.map(drop)
    }

    pub async fn sync_statement(&self, provider_invoice_id: &str) -> Result<Option<BillingSubscription>> {
        let invoice = self.provider.get_invoice(provider_invoice_id).await?;
        let Some(provider_subscription_id) = non_empty(invoice.provider_subscription_id) else {
            return Ok(None);
        };
        let Some(subscription) = self.sync_subscription(&provider_subscription_id, "invoice update").await? else {
            return Ok(None);
        };

        let (service, id) = (self.clone(), provider_invoice_id.to_owned());
        let sync = move || {
            let (service, id, subscription) = (service.clone(), id.clone(), subscription.clone());
            async move { service.sync_locked_statement(&id, subscription).await }
        };
        self.database.with_key(DatabaseLock::BillingStatementSync, provider_invoice_id, sync).await.map(Some)
    }

    async fn sync_locked_statement(&self, id: &str, subscription: BillingSubscription) -> Result<BillingSubscription> {
        let invoice = self.provider.get_invoice(id).await?;
        let ProviderInvoice { period_start, period_end, .. } = invoice;
        let is_draft = invoice.status == DRAFT;
        let statement = NewBillingStatement {
            billing_subscription_id: subscription.id.clone(),
            provider: self.provider.name(),
            provider_invoice_id: invoice.provider_invoice_id,
            status: invoice.status,
            period_start,
            period_end,
            megabyte_months: invoice.megabyte_months,
            subtotal: invoice.subtotal,
            tax: invoice.tax,
            total: invoice.total,
            currency: invoice.currency,
            document_url: invoice.document_url,
            paid_at: invoice.paid_at,
            synced_at: self.ctx.now(),
        };
        self.subscriptions.save_statement(statement).await?;
        if let Some(ended_at) = subscription.ended_at.filter(|ended_at| is_draft && period_end >= *ended_at) {
            self.billing.report_final_usage(&subscription, ended_at).await?;
        }
        Ok(subscription)
    }

    pub async fn backfill_paid_at(&self, #[js(optional)] limit: Option<f64>) -> Result<()> {
        let limit = limit.unwrap_or(PAID_AT_BACKFILL_LIMIT as f64);
        let statements = self.subscriptions.get_paid_statements_missing_paid_at(self.provider.name(), limit).await?;
        for statement in statements {
            let id = statement.provider_invoice_id;
            if let Err(error) = self.backfill_statement_paid_at(&id).await {
                let message = error.message();
                self.logger.warn(&format!("Could not backfill the payment time of statement {id}: {message}"));
            }
            self.subscriptions.mark_paid_at_checked(self.provider.name(), &id).await?;
        }
        Ok(())
    }

    async fn backfill_statement_paid_at(&self, provider_invoice_id: &str) -> Result<()> {
        let (service, id) = (self.clone(), provider_invoice_id.to_owned());
        let backfill = move || {
            let (service, id) = (service.clone(), id.clone());
            async move {
                match service.provider.get_invoice(&id).await?.paid_at {
                    Some(paid_at) => {
                        service.subscriptions.set_statement_paid_at(service.provider.name(), &id, paid_at).await
                    }
                    None => Ok(()),
                }
            }
        };
        self.database.with_key(DatabaseLock::BillingStatementSync, provider_invoice_id, backfill).await
    }

    async fn get_customer(&self, provider_customer_id: &str, sub: Option<&str>) -> Result<Option<BillingCustomer>> {
        let provider = self.provider.name();
        let customer = self.customers.get_customer_by_provider_id(provider, provider_customer_id).await?;
        let Some(sub) = sub.filter(|sub| customer.is_none() && !sub.is_empty()) else {
            return Ok(customer);
        };
        let Some(user) = self.users.get_by_sub(sub).await? else {
            return Ok(None);
        };
        let provider_customer_id = provider_customer_id.to_owned();
        let customer =
            NewBillingCustomer { user_id: user.into_inner().id, provider: self.provider.name(), provider_customer_id };
        self.customers.create_customer(customer).await.map(Some)
    }
}
