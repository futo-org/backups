use backups_shared::constants::MS_PER_DAY;
use component::{Ctx, Error, Model, Result, component};
use js_compat::{JsDate, JsObject};

use crate::constants::RECONCILE_DAYS;
use crate::dto::admin::billing::UserBillingProviderUrlDto;
use crate::enums::BillingStaffAction;
use crate::repositories::billing_customer::BillingCustomerRepository;
use crate::repositories::billing_provider::BillingProviderRepository;
use crate::repositories::billing_subscription::BillingSubscriptionRepository;
use crate::schema::tables::billing_customer::BillingCustomer;
use crate::services::billing::BillingService;
use crate::services::billing_subscription::BillingSubscriptionService;
use crate::utils::billing::is_open;

const SYNC_REASON: &str = "staff billing operation";

#[derive(Clone, Debug, Model, PartialEq)]
pub struct StaffRequest {
    pub user_id: String,
    pub staff_sub: String,
    pub reason: String,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct StaffCancellation {
    #[model(flatten)]
    pub request: StaffRequest,
    pub immediately: bool,
}

#[derive(Clone, Debug, Model, PartialEq)]
pub struct StaffStatementResend {
    #[model(flatten)]
    pub request: StaffRequest,
    pub invoice_id: String,
}

fn no_subscription() -> Error {
    Error::conflict("This user has no eligible subscription")
}

fn describe(request: &StaffRequest, action: BillingStaffAction) -> JsObject {
    JsObject::new()
        .with("staffSub", request.staff_sub.as_str())
        .with("reason", request.reason.as_str())
        .with("billingAction", action.as_str())
}

#[component]
pub struct BillingAdminService {
    ctx: Ctx,
    billing: BillingService,
    customers: BillingCustomerRepository,
    subscriptions: BillingSubscriptionRepository,
    provider: BillingProviderRepository,
    sync: BillingSubscriptionService,
}

#[component]
impl BillingAdminService {
    pub fn new(
        ctx: Ctx,
        billing: BillingService,
        customers: BillingCustomerRepository,
        subscriptions: BillingSubscriptionRepository,
        provider: BillingProviderRepository,
        sync: BillingSubscriptionService,
    ) -> Self {
        Self { ctx, billing, customers, subscriptions, provider, sync }
    }

    pub async fn get_provider_url(&self, request: StaffRequest) -> Result<UserBillingProviderUrlDto> {
        let customer = self.record(&request, BillingStaffAction::OpenProvider, None).await?;
        Ok(UserBillingProviderUrlDto { url: self.provider.get_customer_dashboard_url(&customer.provider_customer_id) })
    }

    pub async fn resync(&self, request: StaffRequest) -> Result<()> {
        let customer = self.record(&request, BillingStaffAction::Resync, None).await?;
        let subscription =
            self.subscriptions.get_latest_subscription(&customer.id).await?.ok_or_else(no_subscription)?;
        let id = &subscription.provider_subscription_id;

        if self.sync.sync_subscription(id, SYNC_REASON).await?.is_none() {
            return Err(Error::conflict("This subscription could not be re-synced"));
        }

        let since = JsDate(self.ctx.now().millis() - RECONCILE_DAYS * MS_PER_DAY);
        for invoice in self.provider.get_recent_invoices(id, since).await? {
            self.sync.sync_statement(&invoice.provider_invoice_id).await?;
        }
        Ok(())
    }

    pub async fn cancel(&self, cancellation: StaffCancellation) -> Result<()> {
        let StaffCancellation { request, immediately } = cancellation;
        let action = if immediately { BillingStaffAction::CancelNow } else { BillingStaffAction::CancelAtPeriodEnd };
        let customer = self.record(&request, action, None).await?;
        let id = self.get_open_subscription_id(&customer).await?;

        if immediately {
            self.provider.cancel_now_and_invoice(&id).await?;
        } else {
            self.provider.cancel(&id).await?;
        }
        self.sync.sync_subscription(&id, SYNC_REASON).await?;
        Ok(())
    }

    pub async fn close_for_account_deletion(&self, request: StaffRequest) -> Result<()> {
        let Some(customer) = self.customers.get_customer_by_user(&request.user_id).await? else {
            return Ok(());
        };

        let checkouts = self.customers.get_open_checkouts(&customer.id).await?;
        let subscription = self.subscriptions.get_latest_subscription(&customer.id).await?;
        let open_subscription = subscription.filter(|subscription| is_open(Some(subscription)));
        if checkouts.is_empty() && open_subscription.is_none() {
            return Ok(());
        }

        if !self.provider.is_enabled() || customer.provider != self.provider.name() {
            return Err(Error::conflict("This user has open billing that cannot be closed from here"));
        }

        for checkout in &checkouts {
            self.provider.close_checkout(&checkout.provider_checkout_id).await?;
            self.customers.mark_checkout_closed(&checkout.id).await?;
        }

        let Some(subscription) = open_subscription else {
            return Ok(());
        };
        let id = &subscription.provider_subscription_id;
        let detail = describe(&request, BillingStaffAction::CancelNow);
        self.subscriptions.record_staff_action(&request.user_id, detail.into()).await?;
        self.provider.cancel_now_and_invoice(id).await?;
        self.sync.sync_subscription(id, SYNC_REASON).await?;
        Ok(())
    }

    pub async fn reactivate(&self, request: StaffRequest) -> Result<()> {
        let customer = self.record(&request, BillingStaffAction::Reactivate, None).await?;
        self.get_open_subscription_id(&customer).await?;
        self.sync.keep(&request.user_id).await
    }

    pub async fn resend_statement(&self, resend: StaffStatementResend) -> Result<()> {
        let StaffStatementResend { request, invoice_id } = resend;
        let customer = self.record(&request, BillingStaffAction::ResendStatement, Some(&invoice_id)).await?;
        let statement = self.subscriptions.get_customer_statement(&customer.id, &invoice_id).await?;

        if statement.is_none_or(|statement| statement.provider != self.provider.name() || statement.status == "draft") {
            return Err(Error::conflict("Choose a finalised statement for this customer"));
        }
        self.provider.resend_statement(&invoice_id).await
    }

    async fn record(
        &self,
        request: &StaffRequest,
        action: BillingStaffAction,
        invoice_id: Option<&str>,
    ) -> Result<BillingCustomer> {
        self.billing.ensure_enabled()?;
        let customer = self.customers.get_customer_by_user(&request.user_id).await?;
        let Some(customer) = customer.filter(|customer| customer.provider == self.provider.name()) else {
            return Err(Error::not_found("This user has no billing customer"));
        };

        let mut detail = describe(request, action);
        if let Some(invoice_id) = invoice_id.filter(|id| !id.is_empty()) {
            detail.insert("invoiceId", invoice_id);
        }
        self.subscriptions.record_staff_action(&request.user_id, detail.into()).await?;
        Ok(customer)
    }

    async fn get_open_subscription_id(&self, customer: &BillingCustomer) -> Result<String> {
        let subscription = self.subscriptions.get_latest_subscription(&customer.id).await?;
        let open = subscription.filter(|subscription| is_open(Some(subscription)));
        open.map(|subscription| subscription.provider_subscription_id).ok_or_else(no_subscription)
    }
}
