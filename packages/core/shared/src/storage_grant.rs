use js_compat::JsDate;

use crate::js;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum StorageGrantTemplate {
    Generic,
    ThankYou,
}

impl StorageGrantTemplate {
    pub const ALL: [&str; 2] = ["generic", "thank_you"];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Generic => "generic",
            Self::ThankYou => "thank_you",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StorageGrant {
    pub is_credit: bool,
    pub free_gigabytes: Option<f64>,
    pub requires_subscription: bool,
    pub keep_minimum: bool,
    pub ends_at: Option<JsDate>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StorageGrantMessage {
    pub subject: &'static str,
    pub intro: &'static str,
    pub allowance: String,
    pub terms: String,
    pub expires: String,
    pub family_notice: Option<&'static str>,
    pub note: &'static str,
}

fn describe_extra_storage(amount: Option<&str>) -> (String, String) {
    match amount {
        Some(amount) => (
            format!("{amount} of extra storage"),
            "This is on top of the storage included in your plan. You need an active subscription and still pay the base price.".into(),
        ),
        None => (
            "Unlimited storage at the base price".into(),
            "An active subscription is required. You still pay the base price.".into(),
        ),
    }
}

fn describe_free_storage(amount: Option<&str>, requires_subscription: bool) -> (String, String) {
    let (terms, limit) = if requires_subscription {
        (
            "An active subscription is required. You pay nothing for storage if this allowance is in effect for the entire billing period and you stay within it. Earlier charges still apply.",
            " If you go over, your plan’s usual charges apply.",
        )
    } else {
        (
            "You can back up and restore without a subscription or payment card.",
            " Without a subscription, backups and restores stop if you exceed this allowance.",
        )
    };
    match amount {
        Some(amount) => (format!("{amount} of free storage"), format!("{terms}{limit}")),
        None => ("Unlimited free storage".into(), terms.into()),
    }
}

fn storage_credit_message(
    template: StorageGrantTemplate,
    grant: &StorageGrant,
    family_member: bool,
) -> StorageGrantMessage {
    let amount = grant.free_gigabytes.unwrap_or(0.0);
    let (subject, intro) = match template {
        StorageGrantTemplate::ThankYou => (
            "Thank you for supporting FUTO Backups",
            "Thank you for helping make FUTO Backups better. We’ve added storage credits to your account.",
        ),
        StorageGrantTemplate::Generic => {
            ("Your FUTO Backups storage credits", "We’ve added storage credits to your FUTO Backups account.")
        }
    };
    let (display, unit) = if amount % 1000.0 == 0.0 { (amount / 1000.0, "TB") } else { (amount, "GB") };
    StorageGrantMessage {
        subject,
        intro,
        allowance: format!("{} {unit}-months of one-time storage credits", js::to_locale_string(display)),
        terms: "Every month with billable storage uses at least 500 GB-months. Storing more uses credits faster. Credits cover the base price first. Your subscription pays any remainder. Without one, backups and restores pause when coverage runs out.".into(),
        expires: match grant.ends_at {
            Some(ends_at) => format!("Unused credits expire on {} UTC.", ends_at.format_long_with_time()),
            None => "These credits never expire.".into(),
        },
        family_notice: family_member.then_some(
            "Your family owner manages storage. You can use these credits when you manage your own billing.",
        ),
        note: if amount < 500.0 {
            "Combine these credits with another top-up or a subscription to cover the monthly minimum."
        } else {
            "An account with enough credits can back up without a subscription or payment card. A family shares its owner’s credits."
        },
    }
}

pub fn storage_grant_message(
    template: StorageGrantTemplate,
    grant: &StorageGrant,
    family_member: bool,
) -> StorageGrantMessage {
    if grant.is_credit {
        return storage_credit_message(template, grant, family_member);
    }
    let amount = grant.free_gigabytes.map(|gigabytes| format!("{} GB", js::to_locale_string(gigabytes)));
    let (allowance, terms) = if grant.keep_minimum {
        describe_extra_storage(amount.as_deref())
    } else {
        describe_free_storage(amount.as_deref(), grant.requires_subscription)
    };
    let (subject, intro) = match template {
        StorageGrantTemplate::ThankYou => (
            "Thank you for supporting FUTO Backups",
            "Thank you for helping make FUTO Backups better. We’ve added a storage allowance to your account to show our appreciation.",
        ),
        StorageGrantTemplate::Generic => {
            ("Your FUTO Backups storage allowance", "We’ve added a storage allowance to your FUTO Backups account.")
        }
    };
    StorageGrantMessage {
        subject,
        intro,
        allowance,
        terms,
        expires: match grant.ends_at {
            Some(ends_at) => format!("This allowance ends on {} UTC.", ends_at.format_long_with_time()),
            None => "This allowance does not expire.".into(),
        },
        family_notice: family_member.then_some(
            "Your family owner manages storage. This allowance applies only when you manage your own billing.",
        ),
        note: "If you manage a family, everyone shares your allowance. If you have multiple allowances, the largest one you qualify for applies.",
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StorageTerms {
    pub free_gigabytes: Option<f64>,
    pub requires_subscription: Option<bool>,
    pub keep_minimum: Option<bool>,
    pub ends_at: Option<JsDate>,
}

pub fn is_storage_upgrade(current: &StorageTerms, next: &StorageTerms) -> bool {
    let (Some(current_size), Some(next_size)) = (current.free_gigabytes, next.free_gigabytes) else {
        return false;
    };
    if current.requires_subscription != next.requires_subscription || current.keep_minimum != next.keep_minimum {
        return false;
    }
    let end = |terms: &StorageTerms| terms.ends_at.map_or(i64::MAX, JsDate::millis);
    let (current_end, next_end) = (end(current), end(next));
    next_size >= current_size && next_end >= current_end && (next_size > current_size || next_end > current_end)
}
