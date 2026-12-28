use component::{Model, js_function};
use js_compat::JsDate;

use crate::utils::js;

const BYTES_PER_GIGABYTE: f64 = 1_000_000_000.0;

#[derive(Clone, Debug, Model, PartialEq)]
pub struct EntitlementGrant {
    pub ends_at: Option<JsDate>,
    pub revoked_at: Option<JsDate>,
    pub created_at: JsDate,
    pub free_gigabytes: Option<f64>,
    pub requires_subscription: bool,
    pub keep_minimum: bool,
}

impl EntitlementGrant {
    fn size(&self) -> f64 {
        self.free_gigabytes.unwrap_or(f64::INFINITY)
    }
}

#[derive(Clone, Debug, Default, Model, PartialEq)]
pub struct Entitlement {
    pub ends_at: Option<JsDate>,
    #[model(optional)]
    pub free_gigabytes: Option<f64>,
    #[model(optional)]
    pub keep_minimum: Option<bool>,
    #[model(optional)]
    pub minimum_waived_gigabytes: Option<f64>,
    #[model(optional)]
    pub minimum_waived_until: Option<JsDate>,
    #[model(optional)]
    pub over_quota: Option<bool>,
}

pub type CurrentEntitlement = Entitlement;

#[derive(Clone, Debug, Default, Model, PartialEq)]
pub struct StorageAllowances {
    pub without_subscription: Option<CurrentEntitlement>,
    pub subscriber_only: Option<CurrentEntitlement>,
}

#[js_function]
pub fn chargeable_bytes(bytes: f64, entitlement: Option<&Entitlement>) -> f64 {
    match entitlement {
        None => bytes,
        Some(Entitlement { free_gigabytes: None, .. }) => 0.0,
        Some(Entitlement { free_gigabytes: Some(free), .. }) => js::max(0.0, bytes - free * BYTES_PER_GIGABYTE),
    }
}

#[js_function]
pub fn waives_minimum(bytes: f64, grant: Option<&Entitlement>) -> bool {
    match grant {
        Some(Entitlement { keep_minimum: Some(true), minimum_waived_gigabytes, .. }) => {
            minimum_waived_gigabytes.is_some_and(|waived| bytes <= waived * BYTES_PER_GIGABYTE)
        }
        grant => grant.is_some() && chargeable_bytes(bytes, grant) == 0.0,
    }
}

#[js_function]
pub fn is_covered(entitlement: Option<&CurrentEntitlement>) -> bool {
    entitlement.is_some_and(|entitlement| entitlement.over_quota != Some(true))
}

#[js_function]
#[js(null)]
pub fn entitlement_end(grant: &EntitlementGrant) -> Option<JsDate> {
    [grant.ends_at, grant.revoked_at].into_iter().flatten().min()
}

fn outlasts(ends_at: Option<JsDate>, other: JsDate) -> bool {
    ends_at.is_none_or(|ends_at| ends_at > other)
}

#[derive(Default)]
struct MinimumWaiver {
    gigabytes: f64,
    until: Option<JsDate>,
}

impl MinimumWaiver {
    fn consider(&mut self, size: f64, ends_at: Option<JsDate>) {
        let extends = size == self.gigabytes && self.until.is_some_and(|until| outlasts(ends_at, until));
        if size > self.gigabytes || extends {
            *self = Self { gigabytes: size, until: ends_at };
        }
    }
}

fn replaces(grant: &EntitlementGrant, ends_at: Option<JsDate>, best: &EntitlementGrant) -> bool {
    if grant.size() != best.size() {
        return grant.size() > best.size();
    }
    if grant.keep_minimum != best.keep_minimum {
        return !grant.keep_minimum;
    }
    entitlement_end(best).is_some_and(|best_end| outlasts(ends_at, best_end))
}

fn strongest<'a>(
    grants: impl IntoIterator<Item = &'a EntitlementGrant>,
    from: JsDate,
    until: JsDate,
) -> Option<Entitlement> {
    let mut best: Option<&EntitlementGrant> = None;
    let mut waiver = MinimumWaiver::default();
    for grant in grants {
        let ends_at = entitlement_end(grant);
        if grant.created_at >= until || !outlasts(ends_at, from) {
            continue;
        }
        if !grant.keep_minimum {
            waiver.consider(grant.size(), ends_at);
        }
        if best.is_none_or(|best| replaces(grant, ends_at, best)) {
            best = Some(grant);
        }
    }

    let best = best?;
    let waived = best.keep_minimum && waiver.gigabytes > 0.0;
    Some(Entitlement {
        ends_at: entitlement_end(best),
        free_gigabytes: best.free_gigabytes,
        keep_minimum: best.keep_minimum.then_some(true),
        minimum_waived_gigabytes: waived.then_some(waiver.gigabytes),
        minimum_waived_until: waiver.until.filter(|_| waived),
        over_quota: None,
    })
}

#[js_function]
#[js(null)]
pub fn entitlement_during(grants: &[EntitlementGrant], from: JsDate, until: JsDate) -> Option<Entitlement> {
    strongest(grants, from, until)
}

fn just_after(at: JsDate) -> JsDate {
    JsDate(at.millis() + 1)
}

#[js_function]
#[js(null)]
pub fn entitlement_at(grants: &[EntitlementGrant], at: JsDate) -> Option<Entitlement> {
    strongest(grants, at, just_after(at))
}

fn size(entitlement: Option<&Entitlement>) -> f64 {
    entitlement.map_or(0.0, |entitlement| entitlement.free_gigabytes.unwrap_or(f64::INFINITY))
}

#[js_function]
pub fn allowances_at(grants: &[EntitlementGrant], at: JsDate) -> StorageAllowances {
    let unconditional = grants.iter().filter(|grant| !grant.requires_subscription);
    let without_subscription = strongest(unconditional, at, just_after(at));
    let subscriber_only =
        entitlement_at(grants, at).filter(|entitlement| size(Some(entitlement)) > size(without_subscription.as_ref()));
    StorageAllowances { without_subscription, subscriber_only }
}
