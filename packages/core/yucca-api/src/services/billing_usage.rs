use std::collections::HashMap;

use backups_shared::connections::billable_bytes;
use backups_shared::constants::MS_PER_DAY;
use backups_shared::features::{self, stages_granting};
use backups_shared::logger::LoggerRepository;
use component::{Ctx, JsMap, Maybe, Result, component};
use indexmap::{IndexMap, IndexSet};
use js_compat::{JsDate, number_to_string};

use crate::constants::{BILLING_GRACE_PERIOD_DAYS, NEVER_METERED, RECONCILE_DAYS};
use crate::env::Env;
use crate::repositories::billing_entitlement::BillingEntitlementRepository;
use crate::repositories::billing_provider::{BillingProviderRepository, ProviderPrice, ProviderUsageReport};
use crate::repositories::billing_subscription::BillingSubscriptionRepository;
use crate::repositories::billing_usage::{BillingUsageRepository, FamilyStay, NewUsageRecord, RepositoryReadings};
use crate::repositories::email_audience::EmailAudienceRepository;
use crate::repositories::storage_credit::{CreditMeter, CreditPayer, StorageCreditRepository, SubscriptionMeter};
use crate::schema::enums::{BillingInactiveReason, BillingStatus};
use crate::services::billing::BillingService;
use crate::services::billing_subscription::BillingSubscriptionService;
use crate::types::billing::{
    BillingSubscriptionToRecord, BillingSubscriptionWithCustomer, RepositoryReading, SubscriptionStatusChange,
    UnreportedUsage,
};
use crate::utils::billing::{SubscriptionPeriod, is_charge_due, is_ending_period};
use crate::utils::entitlement::{Entitlement, EntitlementGrant, chargeable_bytes, entitlement_during, waives_minimum};
use crate::utils::js;
use crate::utils::storage_credit::CreditPeriod;
use crate::utils::usage_math::{
    DayUsage, add_utc_days, amount_for_megabyte_months, charged_megabyte_months, day_megabyte_months,
    first_usage_day_from, start_of_utc_day, to_utc_day, utc_days_between,
};

fn noon_of(day: &str) -> Result<JsDate> {
    Ok(JsDate(start_of_utc_day(day)?.millis() + MS_PER_DAY / 2))
}

struct Day<'a> {
    name: &'a str,
    start: JsDate,
    end: JsDate,
}

impl<'a> Day<'a> {
    fn new(name: &'a str) -> Result<Self> {
        Ok(Self { name, start: start_of_utc_day(name)?, end: start_of_utc_day(&add_utc_days(name, 1.0)?)? })
    }

    fn overlaps(&self, stay: &FamilyStay) -> bool {
        stay.joined_at < self.end && stay.left_at.is_none_or(|left_at| left_at > self.start)
    }
}

struct SubscribedDays<'a> {
    status: BillingStatus,
    first: String,
    end: Option<String>,
    last_recorded_day: Option<&'a str>,
    changes: Vec<(String, &'a SubscriptionStatusChange)>,
}

impl<'a> SubscribedDays<'a> {
    fn new(subscription: &'a BillingSubscriptionToRecord) -> Result<Self> {
        let changes = subscription.status_changes.iter();
        Ok(Self {
            status: subscription.status,
            first: first_usage_day_from(subscription.started_at)?,
            end: subscription.ended_at.map(first_usage_day_from).transpose()?,
            last_recorded_day: subscription.last_recorded_day.as_deref().filter(|day| !day.is_empty()),
            changes: changes
                .map(|change| Ok((first_usage_day_from(change.changed_at)?, change)))
                .collect::<Result<_>>()?,
        })
    }

    fn includes(&self, day: &str) -> bool {
        self.status != BillingStatus::New
            && self.first.as_str() <= day
            && self.end.as_deref().is_none_or(|end| day < end)
    }

    /// Checkout can straddle noon. A confirmed subscription is billed from its start, so its first settled status
    /// applies to the same days as its first usage record.
    fn is_active_on(&self, day: &str) -> bool {
        let settled = |status: &BillingStatus| *status != BillingStatus::New;
        let latest = self.changes.iter().find(|(changed_on, _)| changed_on.as_str() <= day);
        if let Some(status) = latest.map(|(_, change)| change.to_status).filter(settled) {
            return status == BillingStatus::Active;
        }
        let first = self.changes.iter().rev().map(|(_, change)| change).find(|change| settled(&change.to_status));
        let initial = first.map(|change| change.from_status.filter(settled).unwrap_or(change.to_status));
        initial.unwrap_or(self.status) == BillingStatus::Active
    }
}

/// Days start at the UTC noon cutoff of subscription starts and ends, even on late meter readings.
struct Subscribers<'a>(HashMap<&'a str, Vec<SubscribedDays<'a>>>);

impl<'a> Subscribers<'a> {
    fn new(subscriptions: &'a [BillingSubscriptionToRecord]) -> Result<Self> {
        let mut by_user: HashMap<&str, Vec<SubscribedDays<'_>>> = HashMap::new();
        for subscription in subscriptions {
            if let Some(user_id) = subscription.user_id.as_deref().filter(|user_id| !user_id.is_empty()) {
                by_user.entry(user_id).or_default().push(SubscribedDays::new(subscription)?);
            }
        }
        Ok(Self(by_user))
    }

    fn on(&self, owner_id: &str, day: &str) -> Option<&SubscribedDays<'a>> {
        self.0.get(owner_id)?.iter().find(|subscription| subscription.includes(day))
    }

    fn are_active_on(&self, owner_id: &str, day: &str) -> bool {
        self.on(owner_id, day).is_some_and(|subscription| subscription.is_active_on(day))
    }

    fn grants_on(&self, day: &Day<'_>, grants: &JsMap<String, Vec<EntitlementGrant>>) -> IndexMap<String, Entitlement> {
        let on_day = |(id, rules): (&String, &Vec<EntitlementGrant>)| {
            let eligible: Vec<EntitlementGrant> = rules
                .iter()
                .filter(|grant| !grant.requires_subscription || self.are_active_on(id, day.name))
                .cloned()
                .collect();
            Some((id.clone(), entitlement_during(&eligible, day.start, day.end)?))
        };
        grants.iter().filter_map(on_day).collect()
    }
}

struct Family {
    ids: Vec<String>,
    stays: Vec<FamilyStay>,
    grants: JsMap<String, Vec<EntitlementGrant>>,
}

struct Recording<'a> {
    metered_until: &'a JsMap<String, JsDate>,
    subscribers: &'a Subscribers<'a>,
}

impl Recording<'_> {
    fn metered_until(&self, cluster: &str) -> JsDate {
        self.metered_until.get(cluster).copied().unwrap_or(NEVER_METERED)
    }

    fn payer_of<'f>(
        &self,
        family: &'f Family,
        user_id: &'f str,
        day: &Day<'_>,
        grants: &IndexMap<String, Entitlement>,
    ) -> Option<&'f str> {
        let stays = family.stays.iter().filter(|stay| stay.user_id == user_id && day.overlaps(stay));
        stays
            .map(|stay| stay.owner_id.as_str())
            .chain([user_id])
            .find(|id| self.subscribers.on(id, day.name).is_some() || grants.contains_key(*id))
    }
}

#[derive(Default)]
struct ConnectionUsage<'a> {
    kind: &'a str,
    size_bytes: f64,
    object_count: f64,
}

fn total_billable_bytes<'a>(latest: impl Iterator<Item = &'a RepositoryReading>) -> f64 {
    let mut connections: IndexMap<&str, ConnectionUsage<'_>> = IndexMap::new();
    for reading in latest {
        let connection = connections
            .entry(&reading.connection_id)
            .or_insert_with(|| ConnectionUsage { kind: &reading.connection_type, ..ConnectionUsage::default() });
        connection.size_bytes += reading.size_bytes;
        connection.object_count += reading.object_count;
    }
    connections.values().fold(0.0, |sum, connection| {
        sum + billable_bytes(connection.kind, connection.size_bytes, connection.object_count)
    })
}

fn peak_billable_bytes(readings: &[RepositoryReading]) -> f64 {
    let mut latest: IndexMap<&str, &RepositoryReading> = IndexMap::new();
    let mut peak = 0.0;
    for (index, reading) in readings.iter().enumerate() {
        latest.insert(&reading.repository_id, reading);
        if readings.get(index + 1).is_none_or(|next| next.timestamp != reading.timestamp) {
            peak = js::max(peak, total_billable_bytes(latest.values().copied()));
        }
    }
    peak
}

struct Wallets {
    payers: JsMap<String, CreditPayer>,
    enabled: IndexSet<String>,
}

struct Measured {
    user_ids: Vec<String>,
    bytes: f64,
    excess: f64,
    entitled: bool,
}

impl Measured {
    fn into_record<Day>(
        self,
        subscription: &BillingSubscriptionToRecord,
        price: &ProviderPrice,
        day: Day,
    ) -> NewUsageRecord<Day> {
        NewUsageRecord {
            id: Maybe::Absent,
            billing_subscription_id: subscription.id.clone(),
            day,
            user_ids: self.user_ids,
            billable_bytes: self.bytes,
            entitled: Maybe::Value(self.entitled),
            megabyte_months: day_megabyte_months(self.excess),
            unit_amount_decimal: price.unit_amount_decimal.clone(),
            currency: price.currency.clone(),
            reported_at: Maybe::Absent,
            report_attempts: Maybe::Absent,
            last_report_error: Maybe::Absent,
            created_at: Maybe::Absent,
        }
    }
}

struct UnreportedPeriod {
    start: JsDate,
    records: Vec<UnreportedUsage>,
}

#[component]
pub struct BillingUsageService {
    ctx: Ctx,
    billing: BillingService,
    billing_subscriptions: BillingSubscriptionService,
    subscriptions: BillingSubscriptionRepository,
    usage: BillingUsageRepository,
    provider: BillingProviderRepository,
    entitlements: BillingEntitlementRepository,
    credits: StorageCreditRepository,
    audience: EmailAudienceRepository,
    logger: LoggerRepository,
}

#[component]
impl BillingUsageService {
    #[expect(clippy::too_many_arguments)]
    pub fn new(
        ctx: Ctx,
        billing: BillingService,
        billing_subscriptions: BillingSubscriptionService,
        subscriptions: BillingSubscriptionRepository,
        usage: BillingUsageRepository,
        provider: BillingProviderRepository,
        entitlements: BillingEntitlementRepository,
        credits: StorageCreditRepository,
        audience: EmailAudienceRepository,
        logger: LoggerRepository,
    ) -> Self {
        Self {
            ctx,
            billing,
            billing_subscriptions,
            subscriptions,
            usage,
            provider,
            entitlements,
            credits,
            audience,
            logger,
        }
    }

    pub async fn run_jobs(&self, now: JsDate) -> Result<()> {
        self.inactivate_payment_failed(now).await?;
        self.reconcile(now).await?;
        self.billing_subscriptions.backfill_paid_at(None).await?;
        self.record_usage(now).await?;
        self.report_usage(now).await
    }

    async fn inactivate_payment_failed(&self, now: JsDate) -> Result<()> {
        let cutoff = now.plus_days(-BILLING_GRACE_PERIOD_DAYS);
        let count = self.subscriptions.inactivate_payment_failed(cutoff, "grace period ended").await?;
        if count > 0.0 {
            let count = number_to_string(count);
            self.logger.info(&format!("Made {count} subscriptions inactive after a failed payment"));
        }
        Ok(())
    }

    async fn record_usage(&self, now: JsDate) -> Result<()> {
        let today = to_utc_day(now);
        let metered_until = self.usage.get_latest_meter_readings().await?;
        let start_of_today = start_of_utc_day(&today)?;
        for (cluster, latest) in metered_until.iter().filter(|(_, latest)| **latest < start_of_today) {
            let latest = latest.to_iso_string();
            self.logger.warn(&format!("Storage cluster {cluster} has no meter readings since {latest}"));
        }

        let max_event_age = self.provider.usage_limits().max_event_age_days * MS_PER_DAY as f64;
        let ended_since = js::date(now.millis() as f64 - max_event_age)?;
        let subscriptions = self.usage.get_subscriptions_to_record(ended_since).await?;
        let subscribers = Subscribers::new(&subscriptions)?;
        let recording = Recording { metered_until: &metered_until, subscribers: &subscribers };
        let mut wallets = self.get_wallets(now).await?;
        let mut prices = HashMap::new();
        let mut ordered: Vec<&BillingSubscriptionToRecord> = subscriptions.iter().collect();
        ordered.sort_by_key(|subscription| subscription.started_at);
        for subscription in ordered {
            let Some(owner_id) = subscription.user_id.as_deref().filter(|owner_id| !owner_id.is_empty()) else {
                continue;
            };
            if subscription.status == BillingStatus::New {
                continue;
            }
            if let Some(price) = self.price_of(subscription, &mut prices).await {
                self.record_subscription(&recording, &mut wallets, subscription, owner_id, &price, &today).await?;
            }
        }
        for user_id in wallets.enabled.clone() {
            self.record_credit_gap(&recording, &mut wallets, &user_id, &today).await?;
        }
        Ok(())
    }

    async fn get_wallets(&self, now: JsDate) -> Result<Wallets> {
        let payers = self.credits.payers().await?;
        let mut enabled = IndexSet::new();
        let has_started = Env::new(&self.ctx).billing_starts_at().is_some_and(|starts_at| starts_at < now);
        if !payers.is_empty() && has_started {
            let flag = features::BILLING;
            let stages: Vec<String> = stages_granting(flag.stage.as_str()).iter().copied().map(String::from).collect();
            let audience = self.audience.users_with_flag(flag.key, flag.default, &stages, false).await?;
            enabled = audience.into_iter().filter_map(|member| member.user_id).collect();
            enabled.retain(|user_id| payers.contains_key(user_id));
        }
        Ok(Wallets { payers, enabled })
    }

    /// A payer may start or end a subscription while readings are delayed. This walks the gap before the next
    /// subscription, and answers whether it reached the end without an unrecorded paid day.
    async fn record_credit_gap(
        &self,
        recording: &Recording<'_>,
        wallets: &mut Wallets,
        user_id: &str,
        until: &str,
    ) -> Result<bool> {
        let starts_at = Env::new(&self.ctx).billing_starts_at();
        let wallet = wallets.payers.get_mut(user_id).filter(|_| wallets.enabled.contains(user_id));
        let (Some(wallet), Some(starts_at)) = (wallet, starts_at) else {
            return Ok(true);
        };
        let first_unrecorded = match wallet.latest {
            Some(latest) => add_utc_days(&to_utc_day(latest), 1.0)?,
            None => to_utc_day(wallet.first),
        };
        let from = first_unrecorded.max(to_utc_day(starts_at));
        if from.as_str() >= until {
            return Ok(true);
        }
        let stays = self.usage.get_family_stays(user_id, start_of_utc_day(&from)?).await?;
        let mut grants = self.entitlements.get_grants(&[user_id.to_owned()]).await?;
        let mut rules = grants.swap_remove(user_id).unwrap_or_default();
        rules.retain(|grant| !grant.requires_subscription);
        for name in utc_days_between(&from, until)? {
            if let Some(paid) = recording.subscribers.on(user_id, &name) {
                if paid.last_recorded_day.is_none_or(|last_recorded_day| last_recorded_day < name.as_str()) {
                    return Ok(false);
                }
                continue;
            }
            let day = Day::new(&name)?;
            let Some((user_ids, bytes)) = self.measure_payer(recording, &stays, user_id, &day).await? else {
                return Ok(false);
            };
            let allowance = entitlement_during(&rules, day.start, day.end);
            let excess_bytes = chargeable_bytes(bytes, allowance.as_ref());
            let meter = CreditMeter { user_id: user_id.to_owned(), day: day.start, user_ids, excess_bytes };
            self.credits.record(meter, None).await?;
            wallet.latest = Some(day.start);
        }
        Ok(true)
    }

    async fn measure_payer(
        &self,
        recording: &Recording<'_>,
        stays: &[FamilyStay],
        payer_id: &str,
        day: &Day<'_>,
    ) -> Result<Option<(Vec<String>, f64)>> {
        let family = self.usage.get_family_user_ids_during(payer_id, day.start, day.end).await?;
        let billed = self.usage.get_billed_user_ids(day.name).await?;
        let owner_of = |id: &str| {
            let stay = stays.iter().find(|stay| stay.user_id == id && day.overlaps(stay));
            stay.map_or(payer_id, |stay| &stay.owner_id)
        };
        let is_covered_by_payer = |id: &String| {
            !billed.contains(id) && owner_of(id) == payer_id && recording.subscribers.on(id, day.name).is_none()
        };
        let user_ids: Vec<String> = family.into_iter().filter(is_covered_by_payer).collect();
        if user_ids.is_empty() {
            return Ok(Some((user_ids, 0.0)));
        }
        let clusters = self.usage.get_storage_cluster_codes(&user_ids).await?;
        if clusters.iter().any(|cluster| recording.metered_until(cluster) < day.end) {
            return Ok(None);
        }
        let bytes = self.billable_bytes_during(&user_ids, day).await?;
        Ok(Some((user_ids, bytes)))
    }

    async fn price_of<'a>(
        &self,
        subscription: &'a BillingSubscriptionToRecord,
        prices: &mut HashMap<&'a str, ProviderPrice>,
    ) -> Option<ProviderPrice> {
        let price_id = subscription.provider_price_id.as_str();
        if let Some(price) = prices.get(price_id) {
            return Some(price.clone());
        }
        match self.provider.get_price(price_id).await {
            Ok(price) => {
                prices.insert(price_id, price.clone());
                Some(price)
            }
            Err(error) => {
                let id = &subscription.id;
                self.logger
                    .error_cause(&error, &format!("Usage for subscription {id} waits until its price can be read"));
                None
            }
        }
    }

    async fn record_subscription(
        &self,
        recording: &Recording<'_>,
        wallets: &mut Wallets,
        subscription: &BillingSubscriptionToRecord,
        owner_id: &str,
        price: &ProviderPrice,
        today: &str,
    ) -> Result<()> {
        let last_recorded_day = subscription.last_recorded_day.as_deref().filter(|day| !day.is_empty());
        let first_day = match last_recorded_day {
            Some(day) => add_utc_days(day, 1.0)?,
            None => first_usage_day_from(subscription.started_at)?,
        };
        let from = match Env::new(&self.ctx).billing_starts_at() {
            Some(starts_at) => first_day.max(to_utc_day(starts_at)),
            None => first_day,
        };
        if !self.record_credit_gap(recording, wallets, owner_id, from.as_str().min(today)).await? {
            return Ok(());
        }
        let stays = self.usage.get_family_stays(owner_id, start_of_utc_day(&from)?).await?;
        let members = stays.iter().map(|stay| stay.user_id.clone());
        let ids: IndexSet<String> = [owner_id.to_owned()].into_iter().chain(members).collect();
        let ids: Vec<String> = ids.into_iter().collect();
        let granted: Vec<String> = ids.iter().chain(stays.iter().map(|stay| &stay.owner_id)).cloned().collect();
        let grants = self.entitlements.get_grants(&granted).await?;
        let family = Family { ids, stays, grants };

        let clusters = self.usage.get_storage_cluster_codes(&family.ids).await?;
        let end_day = subscription.ended_at.map(first_usage_day_from).transpose()?;
        let metered = clusters.iter().map(|cluster| to_utc_day(recording.metered_until(cluster)));
        let until = metered.chain(end_day).fold(today.to_owned(), Ord::min);

        for name in utc_days_between(&from, &until)? {
            let day = Day::new(&name)?;
            let already_billed = self.usage.get_billed_user_ids(day.name).await?;
            let Some(grants) = self.grants_on(recording, &family, &day).await? else {
                break;
            };
            let user_ids: Vec<String> = family
                .ids
                .iter()
                .filter(|id| recording.payer_of(&family, id, &day, &grants) == Some(owner_id))
                .filter(|id| !already_billed.contains(*id))
                .cloned()
                .collect();
            let bytes = if user_ids.is_empty() { 0.0 } else { self.billable_bytes_during(&user_ids, &day).await? };
            let owner_payer = recording.payer_of(&family, owner_id, &day, &grants).filter(|payer| *payer != owner_id);
            let family_grant = owner_payer.and_then(|payer| grants.get(payer));
            let entitlement = grants.get(owner_id).or(family_grant);
            let entitled = (family_grant.is_some() && user_ids.is_empty()) || waives_minimum(bytes, entitlement);
            let measured = Measured { user_ids, bytes, excess: chargeable_bytes(bytes, entitlement), entitled };
            let has_started = Env::new(&self.ctx).billing_starts_at().is_some();
            let wallet = wallets.payers.get_mut(owner_id).filter(|wallet| has_started && wallet.first < day.end);
            let Some(wallet) = wallet else {
                let record = measured.into_record(subscription, price, day.name.to_owned());
                self.usage.create_usage_record(record).await?;
                continue;
            };
            let Some(period) = self.credit_period_on(subscription, &day).await? else {
                break;
            };
            let meter = CreditMeter {
                user_id: owner_id.to_owned(),
                day: day.start,
                user_ids: measured.user_ids.clone(),
                excess_bytes: measured.excess,
            };
            let record = measured.into_record(subscription, price, day.start);
            self.credits.record(meter, Some(SubscriptionMeter { period, record })).await?;
            wallet.latest = Some(day.start);
        }
        Ok(())
    }

    async fn credit_period_on(
        &self,
        subscription: &BillingSubscriptionToRecord,
        day: &Day<'_>,
    ) -> Result<Option<CreditPeriod>> {
        let noon = noon_of(day.name)?;
        let current = (subscription.current_period_start, subscription.current_period_end);
        let (start, end) = if noon >= current.0 && noon < current.1 {
            current
        } else {
            let Some(period) = self.subscriptions.get_statement_period(&subscription.id, noon).await? else {
                return Ok(None);
            };
            (period.period_start, period.period_end)
        };
        let period_start = start_of_utc_day(&first_usage_day_from(start)?)?;
        let period_end = start_of_utc_day(&first_usage_day_from(end)?)?;
        Ok(Some(CreditPeriod { period_start, period_end, anchor_day: period_start.utc_fields().day as f64 }))
    }

    /// None while a family still waits for readings: recording any later day would advance the last recorded day past
    /// the missing peak.
    async fn grants_on(
        &self,
        recording: &Recording<'_>,
        family: &Family,
        day: &Day<'_>,
    ) -> Result<Option<IndexMap<String, Entitlement>>> {
        let granted = recording.subscribers.grants_on(day, &family.grants);
        let mut within_allowance = IndexMap::with_capacity(granted.len());
        for (id, grant) in granted {
            let hosts = || family.stays.iter().any(|stay| stay.owner_id == id && day.overlaps(stay));
            if grant.free_gigabytes.is_some() && recording.subscribers.on(&id, day.name).is_none() && hosts() {
                let user_ids = self.usage.get_family_user_ids_during(&id, day.start, day.end).await?;
                let clusters = self.usage.get_storage_cluster_codes(&user_ids).await?;
                if clusters.iter().any(|cluster| recording.metered_until(cluster) < day.end) {
                    return Ok(None);
                }
                let peak = self.billable_bytes_during(&user_ids, day).await?;
                if chargeable_bytes(peak, Some(&grant)) > 0.0 {
                    continue;
                }
            }
            within_allowance.insert(id, grant);
        }
        Ok(Some(within_allowance))
    }

    async fn billable_bytes_during(&self, user_ids: &[String], day: &Day<'_>) -> Result<f64> {
        let earliest_baseline_at = day.start.plus_days(-1);
        let readings = self.usage.get_repository_readings(user_ids, day.start, day.end, earliest_baseline_at).await?;
        let RepositoryReadings { opening: mut readings, during } = readings;
        if during.is_empty() {
            return Ok(0.0);
        }
        readings.extend(during);
        Ok(peak_billable_bytes(&readings))
    }

    async fn report_usage(&self, now: JsDate) -> Result<()> {
        let mut periods: IndexMap<String, UnreportedPeriod> = IndexMap::new();
        for record in self.usage.get_unreported_usage().await? {
            let Some(start) = self.period_start_of(&record).await? else {
                self.logger.warn(&format!(
                    "Usage for subscription {} on {} waits until its billing period is known",
                    record.billing_subscription_id, record.day
                ));
                continue;
            };
            let key = format!("{}:{}", record.billing_subscription_id, start.to_iso_string());
            let period = periods.entry(key).or_insert_with(|| UnreportedPeriod { start, records: Vec::new() });
            period.records.push(record);
        }

        for UnreportedPeriod { start, records } in periods.into_values() {
            let Some(last) = records.last() else {
                continue;
            };
            if let Err(error) = self.report_period(start, &records, last, now).await {
                let message = error.message();
                self.usage.mark_usage_report_failed(&last.id, message).await?;
                self.logger.error(&format!(
                    "Usage for subscription {} on {} was not reported: {message}",
                    last.billing_subscription_id, last.day
                ));
            }
        }
        Ok(())
    }

    async fn period_start_of(&self, record: &UnreportedUsage) -> Result<Option<JsDate>> {
        let noon = noon_of(&record.day)?;
        if noon >= record.current_period_end {
            return Ok(None);
        }
        if noon >= record.current_period_start {
            return Ok(Some(record.current_period_start));
        }
        let period = self.subscriptions.get_statement_period(&record.billing_subscription_id, noon).await?;
        Ok(period.map(|period| period.period_start))
    }

    async fn report_period(
        &self,
        start: JsDate,
        records: &[UnreportedUsage],
        last: &UnreportedUsage,
        now: JsDate,
    ) -> Result<()> {
        let UnreportedUsage { billing_subscription_id, day, unit_amount_decimal, .. } = last;
        let (from, until) = (first_usage_day_from(start)?, add_utc_days(day, 1.0)?);
        let usage = self.usage.get_usage_records(billing_subscription_id, &from, &until).await?;
        let carried_over = self.billing.get_carried_over(billing_subscription_id, start).await?;
        let env = Env::new(&self.ctx);
        let charged = charged_megabyte_months(
            &usage.iter().map(DayUsage::from).collect::<Vec<_>>(),
            env.billing_minimum_megabyte_months(),
            env.billing_minimum_megabyte_months_charge(),
            Some(unit_amount_decimal),
        );
        let total = charged + carried_over.charged_megabyte_months;
        let amount = amount_for_megabyte_months(total, unit_amount_decimal);
        let is_reported = is_ending_period(start, SubscriptionPeriod::from(last))
            || is_charge_due(&self.ctx, amount, carried_over.periods);
        let report = ProviderUsageReport {
            provider_customer_id: last.provider_customer_id.clone(),
            key: format!("{billing_subscription_id}:{day}"),
            megabyte_months: if is_reported { total } else { 0.0 },
            timestamp: noon_of(day)?,
        };
        self.provider.report_usage(report).await?;
        let ids: Vec<String> = records.iter().map(|record| record.id.clone()).collect();
        self.usage.mark_usage_reported(&ids, now).await
    }

    async fn reconcile(&self, now: JsDate) -> Result<()> {
        let since = now.plus_days(-RECONCILE_DAYS);
        for subscription in self.subscriptions.get_subscriptions_to_reconcile(since).await? {
            if let Err(error) = self.reconcile_subscription(&subscription).await {
                self.logger.error_cause(&error, &format!("Failed to reconcile subscription {}", subscription.id));
            }
        }
        Ok(())
    }

    async fn reconcile_subscription(&self, subscription: &BillingSubscriptionWithCustomer) -> Result<()> {
        let BillingSubscriptionWithCustomer { id, billing_customer_id, provider_subscription_id, .. } = subscription;
        let about = format!("Billing reconciliation for customer {billing_customer_id}, subscription {id}");
        let Some(remote) = self.provider.get_subscription(provider_subscription_id).await? else {
            let provider = self.provider.name().as_str();
            self.logger.error(&format!("{about}: {provider} has no such subscription, so it was left as it is"));
            return Ok(());
        };
        let failed_locally = subscription.inactive_reason == Some(BillingInactiveReason::PaymentFailed);
        let expected_status =
            if remote.payment_failing && failed_locally { BillingStatus::Inactive } else { remote.status };
        if subscription.status != expected_status
            || subscription.inactive_reason != remote.inactive_reason
            || subscription.payment_failed_at.is_some() != remote.payment_failing
        {
            self.logger.warn(&format!(
                "{about}: Subscription status differs from the provider (local {}, provider {})",
                subscription.status.as_str(),
                remote.status.as_str()
            ));
            self.billing_subscriptions.sync_subscription(provider_subscription_id, "daily reconciliation").await?;
        }
        Ok(())
    }
}
