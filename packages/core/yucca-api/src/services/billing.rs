use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, PoisonError};

use backups_shared::constants::FAMILY_REJOIN_WAIT_DAYS;
use backups_shared::features;
use backups_shared::logger::LoggerRepository;
use component::{Callback, Ctx, Error, JsMap, Maybe, Model, Promise, Result, component};
use futures::FutureExt;
use futures::future::try_join_all;
use indexmap::IndexMap;
use js_compat::{JsDate, JsValue};

use crate::constants::{BILLING_GRACE_PERIOD_DAYS, BILLING_RETENTION_DAYS, MB};
use crate::dto::api::auth::AuthDto;
use crate::dto::billing::{
    BillingDto, BillingEstimate, BillingPayer, BillingPricingDto, BillingStatement, BillingUsageDay, BillingUsageDto,
    BillingUsagePeriod, StorageBalance, SubscriptionStorageAllowance,
};
use crate::env::Env;
use crate::repositories::billing_account::BillingAccountRepository;
use crate::repositories::billing_customer::BillingCustomerRepository;
use crate::repositories::billing_entitlement::BillingEntitlementRepository;
use crate::repositories::billing_provider::{BillingProviderRepository, ProviderCurrentPrice, ProviderUsageReport};
use crate::repositories::billing_subscription::{BillingSubscriptionRepository, CustomerStatement};
use crate::repositories::billing_usage::BillingUsageRepository;
use crate::repositories::storage_credit::StorageCreditRepository;
use crate::repositories::user::UserRepository;
use crate::types::billing::{BillingSubscription, CarriedOver, StatementPeriod, UsageEstimate, UsageRecord};
use crate::utils::billing::{
    SubscriptionPeriod, has_active_subscription, is_backup_allowed, is_billing_required, is_charge_due,
    is_ending_period, is_open, is_payment_failed,
};
use crate::utils::entitlement::{CurrentEntitlement, StorageAllowances, allowances_at, chargeable_bytes, is_covered};
use crate::utils::js;
use crate::utils::usage_math::{
    DayUsage, add_utc_days, amount_for_megabyte_months, billed_megabyte_months, charged_megabyte_months,
    first_usage_day_from, start_of_utc_day, to_utc_day,
};

const PRICING_CACHE_MS: i64 = 5 * 60 * 1000;
const DRAFT: &str = "draft";

#[derive(Clone, Debug, Model, PartialEq)]
pub struct UserEntitlement {
    #[model(flatten)]
    pub entitlement: CurrentEntitlement,
    #[model(optional)]
    pub requires_subscription: Option<bool>,
}

struct CachedPricing {
    read_at: JsDate,
    pricing: Promise<BillingPricingDto>,
}

struct Charge {
    is_draft: bool,
    has_total: bool,
}

impl From<&StatementPeriod> for Charge {
    fn from(statement: &StatementPeriod) -> Self {
        Self { is_draft: statement.status == DRAFT, has_total: js::to_number(&statement.total) > 0.0 }
    }
}

impl From<&CustomerStatement> for Charge {
    fn from(statement: &CustomerStatement) -> Self {
        Self { is_draft: statement.status == DRAFT, has_total: statement.total > 0.0 }
    }
}

struct BilledPeriod {
    billing_subscription_id: String,
    period_start: JsDate,
    period_end: JsDate,
}

fn day_usage(records: &[UsageRecord]) -> Vec<DayUsage> {
    records.iter().map(DayUsage::from).collect()
}

fn last_price(usage: &[UsageRecord]) -> Option<&str> {
    usage.last().map(|record| record.unit_amount_decimal.as_str())
}

fn is_limited(allowances: &StorageAllowances) -> bool {
    let StorageAllowances { without_subscription, subscriber_only } = allowances;
    [without_subscription, subscriber_only].into_iter().flatten().any(|grant| grant.free_gigabytes.is_some())
}

#[component]
pub struct BillingService {
    ctx: Ctx,
    billing_accounts: BillingAccountRepository,
    customers: BillingCustomerRepository,
    subscriptions: BillingSubscriptionRepository,
    usage: BillingUsageRepository,
    provider: BillingProviderRepository,
    users: UserRepository,
    entitlements: BillingEntitlementRepository,
    credits: StorageCreditRepository,
    logger: LoggerRepository,
    pricing: Mutex<Option<CachedPricing>>,
}

#[component]
impl BillingService {
    #[expect(clippy::too_many_arguments)]
    pub fn new(
        ctx: Ctx,
        billing_accounts: BillingAccountRepository,
        customers: BillingCustomerRepository,
        subscriptions: BillingSubscriptionRepository,
        usage: BillingUsageRepository,
        provider: BillingProviderRepository,
        users: UserRepository,
        entitlements: BillingEntitlementRepository,
        credits: StorageCreditRepository,
        logger: LoggerRepository,
    ) -> Self {
        Self {
            ctx,
            billing_accounts,
            customers,
            subscriptions,
            usage,
            provider,
            users,
            entitlements,
            credits,
            logger,
            pricing: Mutex::default(),
        }
    }

    pub fn ensure_enabled(&self) -> Result<()> {
        if self.provider.is_enabled() { Ok(()) } else { Err(Error::service_unavailable("Billing is not enabled")) }
    }

    pub async fn get_pricing(&self) -> Result<BillingPricingDto> {
        self.cached_pricing().await
    }

    fn cached_pricing(&self) -> Promise<BillingPricingDto> {
        let now = self.ctx.now();
        let mut cached = self.pricing.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(known) = cached.as_ref().filter(|known| now.millis() - known.read_at.millis() < PRICING_CACHE_MS) {
            return known.pricing.clone();
        }
        let service = self.clone();
        let pricing = Promise::new(async move { service.read_pricing().await });
        *cached = Some(CachedPricing { read_at: now, pricing: pricing.clone() });
        drop(cached);
        self.ctx.spawn(pricing.clone().map(drop));
        pricing
    }

    async fn read_pricing(&self) -> Result<BillingPricingDto> {
        let mut price = None;
        if self.provider.is_enabled() {
            match self.provider.get_current_price(None).await {
                Ok(current) => price = Some(current),
                Err(error) => {
                    *self.pricing.lock().unwrap_or_else(PoisonError::into_inner) = None;
                    self.logger.error_cause(&error, "Pricing shows no price until the current price can be read");
                }
            }
        }
        let env = Env::new(&self.ctx);
        Ok(BillingPricingDto {
            minimum_megabyte_months: env.billing_minimum_megabyte_months(),
            minimum_megabyte_months_charge: price.as_ref().and_then(|_| env.billing_minimum_megabyte_months_charge()),
            starts_at: env.billing_starts_at(),
            price_per_terabyte_month: price.as_ref().map(|price| price.per_terabyte_month.clone()),
            currency: price.map(|price| price.currency),
        })
    }

    pub async fn get_status(&self, user_id: &str) -> Result<BillingDto> {
        let customer = self.customers.get_customer_by_user(user_id).await?;
        let (subscription, statements) = match &customer {
            Some(customer) => (
                self.subscriptions.get_latest_subscription(&customer.id).await?,
                self.subscriptions.get_statements(&customer.id).await?,
            ),
            None => (None, Vec::new()),
        };
        let subscription = subscription.as_ref();
        let breakdowns = self.estimate_statements(&statements).await?;
        let estimate = match subscription.filter(|_| is_open(subscription)) {
            Some(open) => {
                let estimate = self.estimate(&open.id, open.current_period_start, open.current_period_end).await?;
                Some(BillingEstimate {
                    megabyte_months: estimate.megabyte_months,
                    carried_over_megabyte_months: estimate.carried_over_megabyte_months,
                    amount: estimate.amount,
                    currency: open.currency.clone(),
                })
            }
            None => None,
        };
        let payer_id = self.get_payer_id(user_id).await?;
        let pays = payer_id == user_id;
        let payer = if pays { None } else { self.users.get_by_id(&payer_id).await? };
        let active_backups = if pays { self.billing_accounts.count_backups(user_id).await? } else { 0.0 };
        let billable_bytes = if pays { self.billing_accounts.sum_billable_bytes(user_id).await? } else { 0.0 };
        let family_subscription = match &payer {
            Some(_) => self.subscriptions.get_latest_subscription_by_user(&payer_id).await?,
            None => None,
        };
        let payer_subscription = if payer.is_some() { family_subscription.as_ref() } else { subscription };
        let StorageAllowances { without_subscription: entitlement, subscriber_only } =
            self.get_user_allowances(&payer_id, pays.then_some(billable_bytes)).await?;
        let storage_credits = match &payer {
            Some(_) => self.credits.balances(user_id, self.ctx.now(), None).await?,
            None => self.get_credit_balance(user_id, self.ctx.now(), Some(billable_bytes)).await?,
        };
        let credit_access = if is_payment_failed(payer_subscription) {
            false
        } else if payer.is_some() {
            self.has_credit_access(&payer_id, None).await?
        } else {
            storage_credits.as_ref().is_some_and(|credits| credits.access)
        };
        let price = self.read_price(subscription).await;

        let env = Env::new(&self.ctx);
        let enabled = self.provider.is_enabled();
        let required = is_billing_required(&self.ctx, None);
        let starts_at = env.billing_starts_at();
        let started = starts_at.is_some_and(|starts_at| starts_at <= self.ctx.now());
        let statements =
            statements.iter().zip(&breakdowns).map(|(statement, usage)| self.describe(statement, usage)).collect();
        let covered = is_covered(entitlement.as_ref());
        let payer = payer.map(|payer| BillingPayer {
            name: payer.name,
            backups_allowed: credit_access || covered || is_backup_allowed(&self.ctx, payer_subscription),
        });
        let covered_until = if pays && !credit_access && !covered && !is_backup_allowed(&self.ctx, subscription) {
            self.get_family_cover_end(user_id).await?
        } else {
            None
        };
        let active = has_active_subscription(payer_subscription);

        Ok(BillingDto {
            enabled,
            required,
            starts_at,
            started,
            minimum_charge: price.as_ref().map(|_| env.billing_minimum_charge()),
            minimum_megabyte_months: env.billing_minimum_megabyte_months(),
            minimum_megabyte_months_charge: price.as_ref().and_then(|_| env.billing_minimum_megabyte_months_charge()),
            price_per_terabyte_month: price.as_ref().map(|price| price.per_terabyte_month.clone()),
            currency: price.map(|price| price.currency),
            grace_period_days: BILLING_GRACE_PERIOD_DAYS as f64,
            retention_days: BILLING_RETENTION_DAYS as f64,
            rejoin_wait_days: FAMILY_REJOIN_WAIT_DAYS as f64,
            status: subscription.map(|subscription| subscription.status),
            route: subscription.map(|subscription| subscription.route),
            current_period_start: subscription.map(|subscription| subscription.current_period_start),
            current_period_end: subscription.map(|subscription| subscription.current_period_end),
            cancel_at: subscription.and_then(|subscription| subscription.cancel_at),
            inactive_reason: subscription.and_then(|subscription| subscription.inactive_reason),
            payment_failed_at: subscription.and_then(|subscription| subscription.payment_failed_at),
            estimate,
            statements,
            active_backups,
            billable_bytes,
            payer,
            covered_until,
            storage_credits,
            storage_allowance: entitlement.clone().filter(|entitlement| entitlement.free_gigabytes.is_some()),
            entitlement: entitlement.filter(|_| covered),
            subscription_entitlement: subscriber_only.map(|grant| SubscriptionStorageAllowance::new(grant, active)),
        })
    }

    async fn read_price(&self, subscription: Option<&BillingSubscription>) -> Option<ProviderCurrentPrice> {
        if !self.provider.is_enabled() {
            return None;
        }
        let price_id = subscription.filter(|_| is_open(subscription)).map(|open| open.provider_price_id.as_str());
        let price = self.provider.get_current_price(price_id).await;
        price
            .inspect_err(|error| {
                self.logger.error_cause(error, "Billing shows no price until the current price can be read");
            })
            .ok()
    }

    fn describe(&self, statement: &CustomerStatement, breakdown: &UsageEstimate) -> BillingStatement {
        let Charge { is_draft, has_total } = Charge::from(statement);
        let charged = if is_draft {
            is_charge_due(&self.ctx, breakdown.amount, breakdown.carried_over_periods)
                || is_ending_period(statement.period_start, SubscriptionPeriod::from(statement))
        } else {
            has_total
        };
        let (subtotal, tax, total) = match (is_draft, charged) {
            (false, _) => (statement.subtotal, statement.tax, statement.total),
            (true, true) => (breakdown.amount, 0.0, breakdown.amount),
            (true, false) => (0.0, 0.0, 0.0),
        };
        BillingStatement {
            id: statement.id.clone(),
            status: statement.status.clone(),
            period_start: statement.period_start,
            period_end: statement.period_end,
            currency: statement.currency.clone(),
            document_url: statement.document_url.clone(),
            megabyte_months: breakdown.megabyte_months,
            carried_over_megabyte_months: if charged { breakdown.carried_over_megabyte_months } else { 0.0 },
            carried_forward: !charged && breakdown.megabyte_months > 0.0,
            subtotal,
            tax,
            total,
        }
    }

    pub async fn get_usage(&self, user_id: &str) -> Result<BillingUsageDto> {
        let Some(customer) = self.customers.get_customer_by_user(user_id).await? else {
            return Ok(BillingUsageDto { periods: Vec::new() });
        };
        let subscription = self.subscriptions.get_latest_subscription(&customer.id).await?;
        let statements = self.subscriptions.get_statements(&customer.id).await?;
        let current = subscription.map(|subscription| BilledPeriod {
            billing_subscription_id: subscription.id,
            period_start: subscription.current_period_start,
            period_end: subscription.current_period_end,
        });
        let stated = statements.into_iter().map(|statement| BilledPeriod {
            billing_subscription_id: statement.billing_subscription_id,
            period_start: statement.period_start,
            period_end: statement.period_end,
        });
        let billed: Vec<BilledPeriod> = current.into_iter().chain(stated).collect();
        let unique: IndexMap<_, _> = billed
            .into_iter()
            .rev()
            .map(|period| ((period.billing_subscription_id.clone(), period.period_start), period))
            .collect();

        let mut periods = try_join_all(unique.values().map(|period| self.describe_usage(period))).await?;
        periods.retain(|period| !period.usage.is_empty());
        periods.sort_by_key(|period| std::cmp::Reverse(period.period_start));
        Ok(BillingUsageDto { periods })
    }

    async fn describe_usage(&self, period: &BilledPeriod) -> Result<BillingUsagePeriod> {
        let BilledPeriod { period_start, period_end, .. } = *period;
        let usage = self.usage_within(&period.billing_subscription_id, period_start, period_end).await?;
        let usage = usage
            .into_iter()
            .map(|UsageRecord { day, megabyte_months, .. }| BillingUsageDay { day, megabyte_months })
            .collect();
        Ok(BillingUsagePeriod { period_start, period_end, usage })
    }

    async fn usage_within(&self, subscription_id: &str, start: JsDate, end: JsDate) -> Result<Vec<UsageRecord>> {
        let (from, until) = (first_usage_day_from(start)?, first_usage_day_from(end)?);
        self.usage.get_usage_records(subscription_id, &from, &until).await
    }

    pub async fn estimate(
        &self,
        billing_subscription_id: &str,
        period_start: JsDate,
        period_end: JsDate,
    ) -> Result<UsageEstimate> {
        let usage = self.usage_within(billing_subscription_id, period_start, period_end).await?;
        let carried_over = self.get_carried_over(billing_subscription_id, period_start).await?;
        Ok(self.price(&usage, &carried_over))
    }

    async fn estimate_statements(&self, statements: &[CustomerStatement]) -> Result<Vec<UsageEstimate>> {
        let reads = statements.iter().map(|statement| {
            self.usage_within(&statement.billing_subscription_id, statement.period_start, statement.period_end)
        });
        let ids = statements.iter().map(|statement| statement.id.as_str());
        let usage: HashMap<&str, Vec<UsageRecord>> = ids.zip(try_join_all(reads).await?).collect();
        let mut breakdowns = HashMap::new();
        let mut seen = HashSet::new();
        for CustomerStatement { billing_subscription_id, .. } in statements {
            if seen.insert(billing_subscription_id) {
                let of_subscription =
                    statements.iter().filter(|other| other.billing_subscription_id == *billing_subscription_id);
                self.estimate_in_order(of_subscription.collect(), &usage, &mut breakdowns);
            }
        }
        Ok(statements.iter().map(|statement| breakdowns[statement.id.as_str()]).collect())
    }

    fn estimate_in_order<'a>(
        &self,
        mut ordered: Vec<&'a CustomerStatement>,
        usage: &HashMap<&str, Vec<UsageRecord>>,
        breakdowns: &mut HashMap<&'a str, UsageEstimate>,
    ) {
        ordered.sort_by_key(|statement| statement.period_start);
        let mut carried_over = CarriedOver::default();
        let mut uncounted = ordered.iter().peekable();
        for statement in &ordered {
            while let Some(earlier) = uncounted.next_if(|earlier| earlier.period_end <= statement.period_start) {
                carried_over = self.carry(&carried_over, &Charge::from(*earlier), &usage[earlier.id.as_str()]);
            }
            breakdowns.insert(&statement.id, self.price(&usage[statement.id.as_str()], &carried_over));
        }
    }

    pub async fn get_carried_over(&self, billing_subscription_id: &str, period_start: JsDate) -> Result<CarriedOver> {
        let statements = self.subscriptions.get_statement_periods_before(billing_subscription_id, period_start).await?;
        let mut carried_over = CarriedOver::default();
        for statement in statements {
            let usage =
                self.usage_within(billing_subscription_id, statement.period_start, statement.period_end).await?;
            carried_over = self.carry(&carried_over, &Charge::from(&statement), &usage);
        }
        Ok(carried_over)
    }

    fn price(&self, usage: &[UsageRecord], carried_over: &CarriedOver) -> UsageEstimate {
        let unit_amount_decimal = last_price(usage).or(carried_over.unit_amount_decimal());
        let charged_total = self.charged(usage, unit_amount_decimal) + carried_over.charged_megabyte_months;
        let amount_for = |megabyte_months| match unit_amount_decimal {
            Some(unit_amount) if !unit_amount.is_empty() => amount_for_megabyte_months(megabyte_months, unit_amount),
            _ => 0.0,
        };
        UsageEstimate {
            megabyte_months: self.billed(usage),
            carried_over_megabyte_months: carried_over.megabyte_months,
            carried_over_periods: carried_over.periods,
            carried_over_amount: amount_for(carried_over.charged_megabyte_months),
            charged_megabyte_months: charged_total,
            amount: amount_for(charged_total),
        }
    }

    fn carry(&self, carried_over: &CarriedOver, charge: &Charge, usage: &[UsageRecord]) -> CarriedOver {
        let price = last_price(usage);
        let unit_amount_decimal = price.or(carried_over.unit_amount_decimal());
        let megabyte_months = carried_over.megabyte_months + self.billed(usage);
        let charged_total = carried_over.charged_megabyte_months + self.charged(usage, unit_amount_decimal);
        let charged = if charge.is_draft {
            price.is_some_and(|unit_amount| {
                let amount = amount_for_megabyte_months(charged_total, unit_amount);
                is_charge_due(&self.ctx, amount, carried_over.periods)
            })
        } else {
            charge.has_total
        };
        let unit_amount_decimal = Maybe::or_undefined(unit_amount_decimal.map(str::to_owned));
        if charged || charged_total == 0.0 {
            return CarriedOver { unit_amount_decimal, ..CarriedOver::default() };
        }
        CarriedOver {
            megabyte_months,
            charged_megabyte_months: charged_total,
            periods: carried_over.periods + 1.0,
            unit_amount_decimal,
        }
    }

    fn billed(&self, usage: &[UsageRecord]) -> f64 {
        billed_megabyte_months(&day_usage(usage), Env::new(&self.ctx).billing_minimum_megabyte_months())
    }

    fn charged(&self, usage: &[UsageRecord], unit_amount_decimal: Option<&str>) -> f64 {
        let env = Env::new(&self.ctx);
        charged_megabyte_months(
            &day_usage(usage),
            env.billing_minimum_megabyte_months(),
            env.billing_minimum_megabyte_months_charge(),
            unit_amount_decimal,
        )
    }

    pub async fn report_final_usage(&self, subscription: &BillingSubscription, ended_at: JsDate) -> Result<()> {
        let BillingSubscription { id, current_period_start, current_period_end, .. } = subscription;
        let end_day = first_usage_day_from(ended_at)?;
        let last_day = add_utc_days(&end_day, -1.0)?;
        let last_day_recorded = self.usage.get_usage_records(id, &last_day, &end_day).await?;
        if last_day >= first_usage_day_from(*current_period_start)? && last_day_recorded.is_empty() {
            return Ok(());
        }
        let estimate = self.estimate(id, *current_period_start, *current_period_end).await?;
        let customer = self.customers.get_customer(&subscription.billing_customer_id).await?;
        let report = ProviderUsageReport {
            provider_customer_id: customer.provider_customer_id,
            key: format!("{id}:final:{}", current_period_start.to_iso_string()),
            megabyte_months: estimate.charged_megabyte_months,
            timestamp: JsDate(ended_at.millis() - 1000),
        };
        self.provider.report_usage(report).await
    }

    #[js(null)]
    pub async fn get_entitlement(&self, user_id: &str) -> Result<Option<UserEntitlement>> {
        let StorageAllowances { without_subscription, subscriber_only } =
            self.get_user_allowances(user_id, None).await?;
        if let Some(grant) = subscriber_only {
            let subscription = self.subscriptions.get_latest_subscription_by_user(user_id).await?;
            if has_active_subscription(subscription.as_ref()) {
                return Ok(Some(UserEntitlement { entitlement: grant, requires_subscription: Some(true) }));
            }
        }
        Ok(without_subscription.map(|entitlement| UserEntitlement { entitlement, requires_subscription: None }))
    }

    async fn get_user_allowances(&self, user_id: &str, billable_bytes: Option<f64>) -> Result<StorageAllowances> {
        let known_usage = billable_bytes.map(|bytes| JsMap(IndexMap::from([(user_id.to_owned(), bytes)])));
        let user_ids = [user_id.to_owned()];
        let mut current = self.get_current_entitlements(&user_ids, self.ctx.now(), known_usage.as_ref()).await?;
        Ok(current.swap_remove(user_id).unwrap_or_default())
    }

    pub async fn get_current_entitlements(
        &self,
        user_ids: &[String],
        now: JsDate,
        #[js(optional)] known_usage: Option<&JsMap<String, f64>>,
    ) -> Result<JsMap<String, StorageAllowances>> {
        let grants = self.entitlements.get_grants(user_ids).await?;
        let known = |id: &str| known_usage.and_then(|usage| usage.get(id).copied());
        let mut current = JsMap::default();
        let mut limited = Vec::new();
        for (id, rules) in grants.0 {
            let allowances = allowances_at(&rules, now);
            if allowances.without_subscription.is_none() && allowances.subscriber_only.is_none() {
                continue;
            }
            if known(&id).is_none() && is_limited(&allowances) {
                limited.push(id.clone());
            }
            current.insert(id, allowances);
        }

        let usage = self.billing_accounts.sum_billable_bytes_by_owner(&limited).await?;
        for (id, allowances) in current.iter_mut() {
            let bytes = known(id).or_else(|| usage.get(id).copied()).unwrap_or(0.0);
            let StorageAllowances { without_subscription, subscriber_only } = allowances;
            for grant in [without_subscription, subscriber_only].into_iter().flatten() {
                if grant.free_gigabytes.is_some() {
                    grant.over_quota = Some(self.is_over_quota(bytes, grant));
                }
            }
        }
        Ok(current)
    }

    fn is_over_quota(&self, bytes: f64, grant: &CurrentEntitlement) -> bool {
        let included_bytes = match grant.keep_minimum {
            Some(true) => Env::new(&self.ctx).billing_minimum_megabyte_months() * MB,
            _ => 0.0,
        };
        chargeable_bytes(bytes, Some(grant)) > included_bytes
    }

    pub async fn get_credit_balance(
        &self,
        user_id: &str,
        now: JsDate,
        #[js(optional)] known_bytes: Option<f64>,
    ) -> Result<Option<StorageBalance>> {
        let owner_id = user_id.to_owned();
        let current_bytes = Callback::on(self, move |service| {
            let owner_id = owner_id.clone();
            async move { service.get_chargeable_bytes(&owner_id, now, known_bytes).await }
        });
        self.credits.balances(user_id, now, Some(current_bytes)).await
    }

    /// The meter includes everyone who shared the account at any point today, including departures.
    async fn get_chargeable_bytes(&self, owner_id: &str, now: JsDate, known_bytes: Option<f64>) -> Result<f64> {
        let today = to_utc_day(now);
        let (from, until) = (start_of_utc_day(&today)?, start_of_utc_day(&add_utc_days(&today, 1.0)?)?);
        let family = self.usage.get_family_user_ids_during(owner_id, from, until).await?;
        let bytes = match known_bytes.filter(|_| family.len() == 1) {
            Some(bytes) => bytes,
            None => self.billing_accounts.sum_billable_bytes_for_users(&family).await?,
        };
        let known_usage = JsMap(IndexMap::from([(owner_id.to_owned(), bytes)]));
        let grants = self.get_current_entitlements(&[owner_id.to_owned()], now, Some(&known_usage)).await?;
        Ok(chargeable_bytes(bytes, grants.get(owner_id).and_then(|grants| grants.without_subscription.as_ref())))
    }

    pub async fn has_credit_access(&self, user_id: &str, #[js(optional)] now: Option<JsDate>) -> Result<bool> {
        let now = now.unwrap_or_else(|| self.ctx.now());
        let balance = self.get_credit_balance(user_id, now, None).await?;
        Ok(balance.is_some_and(|balance| balance.access))
    }

    pub async fn get_payer_id(&self, user_id: &str) -> Result<String> {
        let membership = self.billing_accounts.get_membership(user_id, None).await?;
        Ok(membership.map_or_else(|| user_id.to_owned(), |membership| membership.owner_id))
    }

    pub async fn ensure_backup_allowed(&self, auth: &AuthDto) -> Result<()> {
        if auth.features.get(features::BILLING.key).and_then(JsValue::as_bool) != Some(true) {
            return Ok(());
        }
        let payer_id = self.get_payer_id(&auth.id).await?;
        let subscription = self.subscriptions.get_latest_subscription_by_user(&payer_id).await?;
        if is_backup_allowed(&self.ctx, subscription.as_ref()) {
            return Ok(());
        }
        let payment_failed = is_payment_failed(subscription.as_ref());
        let credits = self.get_credit_balance(&payer_id, self.ctx.now(), None).await?;
        if !payment_failed && credits.as_ref().is_some_and(|credits| credits.access) {
            return Ok(());
        }
        let entitlement = self.get_user_allowances(&payer_id, None).await?.without_subscription;
        if is_covered(entitlement.as_ref()) || self.get_family_cover_end(&auth.id).await?.is_some() {
            return Ok(());
        }

        let pays = payer_id == auth.id;
        if credits.is_some() && !payment_failed {
            return Err(Error::forbidden(match pays {
                true => {
                    "Your storage credits cannot cover this period. Add credits or subscribe to resume backups and \
                     restores."
                }
                false => "Your family needs more credits or a subscription. Ask the family owner to review billing.",
            }));
        }
        let over_quota = entitlement.is_some_and(|entitlement| entitlement.over_quota == Some(true));
        Err(Error::forbidden(self.refusal(pays, payment_failed, over_quota)))
    }

    fn refusal(&self, pays: bool, payment_failed: bool, over_quota: bool) -> String {
        match (payment_failed, over_quota, pays) {
            (false, true, true) => {
                "Your storage exceeds your free allowance. Subscribe on the billing page to resume backups and \
                 restores."
                    .into()
            }
            (false, true, false) => {
                "Your family exceeds its free storage allowance. Ask your family's owner to subscribe to resume \
                 backups and restores."
                    .into()
            }
            (true, _, false) => {
                "Your family's account is inactive because a payment failed. Ask your family's owner to update their \
                 payment details to resume backups and restores."
                    .into()
            }
            (false, false, false) => {
                "Ask your family's owner to subscribe on the billing page to start backing up.".into()
            }
            (true, _, true) => format!(
                "This account is inactive because a payment failed. Update your payment details at {} to resume \
                 backups and restores.",
                Env::new(&self.ctx).billing_return_url()
            ),
            (false, false, true) => "Subscribe on the billing page to start backing up.".into(),
        }
    }

    async fn get_family_cover_end(&self, user_id: &str) -> Result<Option<JsDate>> {
        let today = to_utc_day(self.ctx.now());
        let day_start = start_of_utc_day(&today)?;
        let day_end = start_of_utc_day(&add_utc_days(&today, 1.0)?)?;
        for owner_id in self.billing_accounts.get_owners_left_since(user_id, day_start).await? {
            if self.covered_family_during(&owner_id, day_start, day_end).await? {
                return Ok(Some(day_end));
            }
        }
        Ok(None)
    }

    async fn covered_family_during(&self, owner_id: &str, from: JsDate, until: JsDate) -> Result<bool> {
        let subscription = self.subscriptions.get_latest_subscription_by_user(owner_id).await?;
        if is_backup_allowed(&self.ctx, subscription.as_ref())
            || (!is_payment_failed(subscription.as_ref()) && self.has_credit_access(owner_id, None).await?)
        {
            return Ok(true);
        }
        let entitlement = self.get_user_allowances(owner_id, None).await?.without_subscription;
        if !is_covered(entitlement.as_ref()) {
            return Ok(false);
        }
        if entitlement.as_ref().is_none_or(|entitlement| entitlement.free_gigabytes.is_none()) {
            return Ok(true);
        }
        let family = self.usage.get_family_user_ids_during(owner_id, from, until).await?;
        let total = self.billing_accounts.sum_billable_bytes_for_users(&family).await?;
        let exceeds_allowance = chargeable_bytes(total, entitlement.as_ref()) > 0.0;
        Ok(!exceeds_allowance)
    }
}
