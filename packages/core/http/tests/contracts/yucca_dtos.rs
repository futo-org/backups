use std::sync::LazyLock;

use http_server::openapi::Dto;
use http_server::schema::*;
use js_compat::{JsObject, JsValue};

use super::closures;

pub static ISO_DATETIME_TO_DATE: LazyLock<Schema> = LazyLock::new(iso_datetime_to_date);

pub static ALLOWLIST_ADD_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("email", SHARED1.clone()), ("staged", SHARED2.clone())]).id("AllowlistAddRequestDto"));

pub static SHARED1: LazyLock<Schema> = LazyLock::new(email);

pub static SHARED2: LazyLock<Schema> =
    LazyLock::new(|| SHARED3.optional().describe("Stage the entry without allowing login yet"));

pub static SHARED3: LazyLock<Schema> = LazyLock::new(boolean);

pub static ALLOWLIST_ENTRIES_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("items", SHARED4.clone())]).id("AllowlistEntriesResponseDto"));

pub static SHARED4: LazyLock<Schema> = LazyLock::new(|| array(ALLOWLIST_ENTRY_DTO.clone()));

pub static ALLOWLIST_ENTRY_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED5.clone()),
        ("email", SHARED6.clone()),
        ("inviteCode", SHARED7.clone()),
        ("invited", SHARED8.clone()),
        ("inviteUsed", SHARED9.clone()),
        ("inviteUsedAt", SHARED10.clone()),
        ("inviteEmailSentAt", SHARED11.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
    ])
    .id("AllowlistEntryDto")
});

pub static SHARED5: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED6: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED7: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED8: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED9: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED10: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED11: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static ALLOWLIST_ENTRY_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("entry", ALLOWLIST_ENTRY_DTO.clone())]).id("AllowlistEntryResponseDto"));

pub static ALLOWLIST_INVITE_BATCH_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("count", SHARED12.clone())]).id("AllowlistInviteBatchRequestDto"));

pub static SHARED12: LazyLock<Schema> = LazyLock::new(|| int().min(1.0).max(500.0));

pub static ALLOWLIST_INVITE_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("emails", SHARED13.clone())]).id("AllowlistInviteRequestDto"));

pub static SHARED13: LazyLock<Schema> = LazyLock::new(|| array(SHARED14.clone()).min(1.0));

pub static SHARED14: LazyLock<Schema> = LazyLock::new(email);

pub static ALLOWLIST_LIST_QUERY_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("cursor", SHARED15.clone()), ("limit", SHARED16.clone())]).id("AllowlistListQueryDto"));

pub static SHARED15: LazyLock<Schema> = LazyLock::new(|| uuid().optional());

pub static SHARED16: LazyLock<Schema> =
    LazyLock::new(|| SHARED17.optional().meta(JsObject::new().with("default", JsValue::from(50.0))));

pub static SHARED17: LazyLock<Schema> = LazyLock::new(|| string().regex(r#"^\d+$"#, ""));

pub static ALLOWLIST_LIST_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("items", SHARED18.clone()), ("nextCursor", SHARED19.clone())]).id("AllowlistListResponseDto")
});

pub static SHARED18: LazyLock<Schema> = LazyLock::new(|| array(ALLOWLIST_ENTRY_DTO.clone()));

pub static SHARED19: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static ADMIN_ANNOUNCEMENT_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED20.clone()),
        ("title", SHARED21.clone()),
        ("body", SHARED22.clone()),
        ("severity", ANNOUNCEMENT_SEVERITY.clone()),
        ("dismissable", SHARED23.clone()),
        ("showSignedOut", SHARED24.clone()),
        ("linkLabel", SHARED25.clone()),
        ("linkUrl", SHARED26.clone()),
        ("expiresAt", ISO_DATETIME_TO_DATE.clone()),
        ("apps", SHARED27.clone()),
        ("connectionTypes", SHARED28.clone()),
        ("featureFlags", SHARED30.clone()),
        ("testingGroupIds", SHARED32.clone()),
        ("createdBy", SHARED34.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
        ("updatedAt", ISO_DATETIME_TO_DATE.clone()),
    ])
    .id("AdminAnnouncementDto")
});

pub static SHARED20: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED21: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED22: LazyLock<Schema> = LazyLock::new(string);

pub static ANNOUNCEMENT_SEVERITY: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["info", "success", "warning", "danger"]).id("AnnouncementSeverity"));

pub static SHARED23: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED24: LazyLock<Schema> =
    LazyLock::new(|| boolean().describe("Also shown to visitors who are not signed in"));

pub static SHARED25: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED26: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED27: LazyLock<Schema> =
    LazyLock::new(|| array(ANNOUNCEMENT_APP.clone()).max(10.0).describe("Apps that show it; every app when empty"));

pub static ANNOUNCEMENT_APP: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["web", "immich", "standalone", "macos", "windows"]).id("AnnouncementApp"));

pub static SHARED28: LazyLock<Schema> = LazyLock::new(|| {
    array(SHARED29.clone()).max(10.0).describe(
        "Users with a connection of one of these types; nobody is excluded \
when empty",
    )
});

pub static SHARED29: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["immich", "standalone", "restic", "macos", "windows", "linux"]));

pub static SHARED30: LazyLock<Schema> = LazyLock::new(|| {
    array(SHARED31.clone()).max(50.0).describe(
        "Users with one of these flags resolved on; nobody is excluded \
when empty",
    )
});

pub static SHARED31: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED32: LazyLock<Schema> = LazyLock::new(|| {
    array(SHARED33.clone()).max(50.0).describe(
        "Members of one of these testing groups; nobody is excluded when \
empty",
    )
});

pub static SHARED33: LazyLock<Schema> = LazyLock::new(uuid);

pub static SHARED34: LazyLock<Schema> = LazyLock::new(string);

pub static ANNOUNCEMENT_CREATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("title", SHARED35.clone()),
        ("body", SHARED37.clone()),
        ("severity", ANNOUNCEMENT_SEVERITY.clone()),
        ("dismissable", SHARED38.clone()),
        ("showSignedOut", SHARED39.clone()),
        ("linkLabel", SHARED41.clone()),
        ("linkUrl", SHARED43.clone()),
        ("expiresAt", ISO_DATETIME_TO_DATE.clone()),
        ("apps", SHARED45.clone()),
        ("connectionTypes", SHARED46.clone()),
        ("featureFlags", SHARED47.clone()),
        ("testingGroupIds", SHARED48.clone()),
    ])
    .id("AnnouncementCreateRequestDto")
});

pub static SHARED35: LazyLock<Schema> = LazyLock::new(|| SHARED36.min(1.0).max(200.0));

pub static SHARED36: LazyLock<Schema> = LazyLock::new(|| {
    string().trim().refine(closures::has_no_control_character).error("Must not contain control characters")
});

pub static SHARED37: LazyLock<Schema> = LazyLock::new(|| string().trim().min(1.0).max(2000.0));

pub static SHARED38: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED39: LazyLock<Schema> = LazyLock::new(|| SHARED40.default(JsValue::from(false)));

pub static SHARED40: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED41: LazyLock<Schema> = LazyLock::new(|| SHARED42.default(JsValue::Null));

pub static SHARED42: LazyLock<Schema> = LazyLock::new(|| SHARED36.min(1.0).max(100.0).nullable());

pub static SHARED43: LazyLock<Schema> = LazyLock::new(|| SHARED44.default(JsValue::Null));

pub static SHARED44: LazyLock<Schema> = LazyLock::new(|| http_url().max(2000.0).nullable());

pub static SHARED45: LazyLock<Schema> = LazyLock::new(|| SHARED27.default(JsValue::Array(vec![].into())));

pub static SHARED46: LazyLock<Schema> = LazyLock::new(|| SHARED28.default(JsValue::Array(vec![].into())));

pub static SHARED47: LazyLock<Schema> = LazyLock::new(|| SHARED30.default(JsValue::Array(vec![].into())));

pub static SHARED48: LazyLock<Schema> = LazyLock::new(|| SHARED32.default(JsValue::Array(vec![].into())));

pub static ANNOUNCEMENT_LIST_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("items", SHARED49.clone())]).id("AnnouncementListResponseDto"));

pub static SHARED49: LazyLock<Schema> = LazyLock::new(|| array(ADMIN_ANNOUNCEMENT_DTO.clone()));

pub static ANNOUNCEMENT_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("announcement", ADMIN_ANNOUNCEMENT_DTO.clone())]).id("AnnouncementResponseDto"));

pub static ANNOUNCEMENT_UPDATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("title", SHARED50.clone()),
        ("body", SHARED51.clone()),
        ("severity", SHARED52.clone()),
        ("dismissable", SHARED53.clone()),
        ("showSignedOut", SHARED54.clone()),
        ("linkLabel", SHARED55.clone()),
        ("linkUrl", SHARED56.clone()),
        ("expiresAt", SHARED57.clone()),
        ("apps", SHARED58.clone()),
        ("connectionTypes", SHARED59.clone()),
        ("featureFlags", SHARED60.clone()),
        ("testingGroupIds", SHARED61.clone()),
    ])
    .id("AnnouncementUpdateRequestDto")
});

pub static SHARED50: LazyLock<Schema> = LazyLock::new(|| SHARED35.optional());

pub static SHARED51: LazyLock<Schema> = LazyLock::new(|| SHARED37.optional());

pub static SHARED52: LazyLock<Schema> = LazyLock::new(|| ANNOUNCEMENT_SEVERITY.optional());

pub static SHARED53: LazyLock<Schema> = LazyLock::new(|| SHARED38.optional());

pub static SHARED54: LazyLock<Schema> = LazyLock::new(|| SHARED40.optional());

pub static SHARED55: LazyLock<Schema> = LazyLock::new(|| SHARED42.optional());

pub static SHARED56: LazyLock<Schema> = LazyLock::new(|| SHARED44.optional());

pub static SHARED57: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.optional());

pub static SHARED58: LazyLock<Schema> = LazyLock::new(|| SHARED27.optional());

pub static SHARED59: LazyLock<Schema> = LazyLock::new(|| SHARED28.optional());

pub static SHARED60: LazyLock<Schema> = LazyLock::new(|| SHARED30.optional());

pub static SHARED61: LazyLock<Schema> = LazyLock::new(|| SHARED32.optional());

pub static BILLING_DOMAIN_ENTITLEMENT_CREATE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    strict_object([
        ("requiresSubscription", SHARED62.clone()),
        ("keepMinimum", SHARED64.clone()),
        ("endsAt", SHARED66.clone()),
        ("reason", SHARED67.clone()),
        ("domain", SHARED68.clone()),
    ])
    .refine(closures::keeps_minimum_with_subscription)
    .error("Keeping the base price requires a subscription")
    .id("BillingDomainEntitlementCreateDto")
});

pub static SHARED62: LazyLock<Schema> = LazyLock::new(|| {
    SHARED63.optional().describe(
        "Only discount storage while the payer is subscribed. Defaults \
to false.",
    )
});

pub static SHARED63: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED64: LazyLock<Schema> = LazyLock::new(|| {
    SHARED65.optional().describe(
        "Keep the base plan charge and add this storage to the plan. Requires \
a subscription.",
    )
});

pub static SHARED65: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED66: LazyLock<Schema> = LazyLock::new(|| {
    ISO_DATETIME_TO_DATE.nullable().describe("When storage stops being free; null keeps it free forever")
});

pub static SHARED67: LazyLock<Schema> = LazyLock::new(|| string().trim().min(1.0).error("Enter a reason").max(500.0));

pub static SHARED68: LazyLock<Schema> = LazyLock::new(|| {
    string().trim().to_lower_case().transform(closures::strip_at).pipe(
        string()
            .regex(r#"^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$"#, "")
            .error("Enter a domain"),
    )
});

pub static BILLING_ENTITLEMENT_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED69.clone()),
        ("userId", SHARED70.clone()),
        ("email", SHARED71.clone()),
        ("domain", SHARED72.clone()),
        ("freeGigabytes", SHARED73.clone()),
        ("requiresSubscription", SHARED75.clone()),
        ("keepMinimum", SHARED76.clone()),
        ("endsAt", SHARED77.clone()),
        ("revokedAt", SHARED78.clone()),
        ("revokedBy", SHARED79.clone()),
        ("reason", SHARED80.clone()),
        ("createdBy", SHARED81.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
    ])
    .id("BillingEntitlementDto")
});

pub static SHARED69: LazyLock<Schema> = LazyLock::new(uuid);

pub static SHARED70: LazyLock<Schema> = LazyLock::new(|| uuid().nullable());

pub static SHARED71: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED72: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED73: LazyLock<Schema> = LazyLock::new(|| SHARED74.nullable());

pub static SHARED74: LazyLock<Schema> = LazyLock::new(|| int().gt(0.0).max(9007199.0));

pub static SHARED75: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED76: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED77: LazyLock<Schema> =
    LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable().describe("Null when it never ends"));

pub static SHARED78: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED79: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED80: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED81: LazyLock<Schema> = LazyLock::new(string);

pub static BILLING_ENTITLEMENT_LIST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("entitlements", SHARED82.clone())]).id("BillingEntitlementListDto"));

pub static SHARED82: LazyLock<Schema> = LazyLock::new(|| array(BILLING_ENTITLEMENT_DTO.clone()));

pub static BILLING_OVERVIEW_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("generatedAt", ISO_DATETIME_TO_DATE.clone()),
        ("recentDays", SHARED83.clone()),
        ("subscriptions", BILLING_SUBSCRIPTION_COUNTS_DTO.clone()),
        ("customers", SHARED91.clone()),
        ("entitledUsers", SHARED92.clone()),
        ("currencies", SHARED93.clone()),
        ("outstanding", SHARED99.clone()),
        ("paymentFailures", SHARED109.clone()),
        ("metering", BILLING_METERING_DTO.clone()),
        ("carriedOver", SHARED126.clone()),
        ("renewals", SHARED130.clone()),
        ("cancellations", SHARED133.clone()),
        ("retention", SHARED134.clone()),
        ("notices", SHARED136.clone()),
    ])
    .id("BillingOverviewDto")
});

pub static SHARED83: LazyLock<Schema> = LazyLock::new(|| number().describe("Window of the \"recently\" figures"));

pub static BILLING_SUBSCRIPTION_COUNTS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("new", SHARED84.clone()),
        ("active", SHARED85.clone()),
        ("pastDue", SHARED86.clone()),
        ("inactive", SHARED87.clone()),
        ("paused", SHARED88.clone()),
        ("cancelling", SHARED89.clone()),
        ("endedRecently", SHARED90.clone()),
    ])
    .id("BillingSubscriptionCountsDto")
});

pub static SHARED84: LazyLock<Schema> =
    LazyLock::new(|| number().describe("Open subscriptions whose first payment has not completed"));

pub static SHARED85: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED86: LazyLock<Schema> =
    LazyLock::new(|| number().describe("Active subscriptions in their grace period after a failed payment"));

pub static SHARED87: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED88: LazyLock<Schema> = LazyLock::new(|| number().describe("Inactive because a payment failed"));

pub static SHARED89: LazyLock<Schema> = LazyLock::new(|| number().describe("Open subscriptions scheduled to cancel"));

pub static SHARED90: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED91: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED92: LazyLock<Schema> =
    LazyLock::new(|| number().describe("Users with a storage allowance through their current payer"));

pub static SHARED93: LazyLock<Schema> = LazyLock::new(|| array(BILLING_CURRENCY_TOTALS_DTO.clone()));

pub static BILLING_CURRENCY_TOTALS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("currency", SHARED94.clone()),
        ("currentPeriodEstimate", SHARED95.clone()),
        ("outstanding", SHARED96.clone()),
        ("outstandingCount", SHARED97.clone()),
        ("paidRecently", SHARED98.clone()),
    ])
    .id("BillingCurrencyTotalsDto")
});

pub static SHARED94: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED95: LazyLock<Schema> =
    LazyLock::new(|| number().describe("Usage so far in open periods, minimums applied, in minor units"));

pub static SHARED96: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED97: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED98: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED99: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("total", number().describe("Matching rows, of which at most the first page is listed")),
        ("items", array(BILLING_OUTSTANDING_STATEMENT_DTO.clone())),
    ])
});

pub static BILLING_OUTSTANDING_STATEMENT_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("userId", SHARED100.clone()),
        ("email", SHARED102.clone()),
        ("providerInvoiceId", SHARED103.clone()),
        ("status", SHARED104.clone()),
        ("periodStart", ISO_DATETIME_TO_DATE.clone()),
        ("periodEnd", ISO_DATETIME_TO_DATE.clone()),
        ("amount", SHARED105.clone()),
        ("currency", SHARED106.clone()),
        ("documentUrl", SHARED107.clone()),
        ("paymentFailedAt", SHARED108.clone()),
    ])
    .id("BillingOutstandingStatementDto")
});

pub static SHARED100: LazyLock<Schema> =
    LazyLock::new(|| SHARED101.nullable().describe("Null once the user is deleted"));

pub static SHARED101: LazyLock<Schema> = LazyLock::new(uuid);

pub static SHARED102: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED103: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED104: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED105: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED106: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED107: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED108: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED109: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("total", number().describe("Matching rows, of which at most the first page is listed")),
        ("items", array(BILLING_PAYMENT_FAILURE_DTO.clone())),
    ])
});

pub static BILLING_PAYMENT_FAILURE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("userId", SHARED100.clone()),
        ("email", SHARED102.clone()),
        ("subscriptionId", SHARED110.clone()),
        ("status", SHARED111.clone()),
        ("inactiveReason", SHARED112.clone()),
        ("currency", SHARED113.clone()),
        ("paymentFailedAt", SHARED114.clone()),
        ("pausesAt", SHARED115.clone()),
        ("inactiveSince", SHARED116.clone()),
    ])
    .id("BillingPaymentFailureDto")
});

pub static SHARED110: LazyLock<Schema> = LazyLock::new(uuid);

pub static SHARED111: LazyLock<Schema> = LazyLock::new(|| enumeration(["new", "active", "inactive"]));

pub static SHARED112: LazyLock<Schema> = LazyLock::new(|| enumeration(["payment_failed", "cancelled"]).nullable());

pub static SHARED113: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED114: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED115: LazyLock<Schema> =
    LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable().describe("When backups pause unless the payment succeeds"));

pub static SHARED116: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static BILLING_METERING_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("staleAfterDays", SHARED117.clone()),
        ("unreportedDays", SHARED118.clone()),
        ("staleDays", SHARED119.clone()),
        ("failingDays", SHARED120.clone()),
        ("oldestUnreportedDay", SHARED121.clone()),
        ("subscriptions", SHARED122.clone()),
    ])
    .id("BillingMeteringDto")
});

pub static SHARED117: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED118: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED119: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED120: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED121: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED122: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("total", number().describe("Matching rows, of which at most the first page is listed")),
        ("items", array(BILLING_UNREPORTED_USAGE_DTO.clone())),
    ])
});

pub static BILLING_UNREPORTED_USAGE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("userId", SHARED100.clone()),
        ("email", SHARED102.clone()),
        ("subscriptionId", SHARED110.clone()),
        ("status", SHARED111.clone()),
        ("inactiveReason", SHARED112.clone()),
        ("currency", SHARED113.clone()),
        ("days", SHARED123.clone()),
        ("oldestDay", ISO_DATETIME_TO_DATE.clone()),
        ("reportAttempts", SHARED124.clone()),
        ("lastReportError", SHARED125.clone()),
    ])
    .id("BillingUnreportedUsageDto")
});

pub static SHARED123: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED124: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED125: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED126: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("total", number().describe("Matching rows, of which at most the first page is listed")),
        ("items", array(BILLING_CARRIED_OVER_DTO.clone())),
    ])
});

pub static BILLING_CARRIED_OVER_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("userId", SHARED100.clone()),
        ("email", SHARED102.clone()),
        ("subscriptionId", SHARED110.clone()),
        ("status", SHARED111.clone()),
        ("inactiveReason", SHARED112.clone()),
        ("currency", SHARED113.clone()),
        ("periods", SHARED127.clone()),
        ("megabyteMonths", SHARED128.clone()),
        ("amount", SHARED129.clone()),
        ("currentPeriodEnd", ISO_DATETIME_TO_DATE.clone()),
    ])
    .id("BillingCarriedOverDto")
});

pub static SHARED127: LazyLock<Schema> = LazyLock::new(|| number().describe("Periods the balance has been carried"));

pub static SHARED128: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED129: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED130: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("total", number().describe("Matching rows, of which at most the first page is listed")),
        ("items", array(BILLING_PERIOD_DTO.clone())),
    ])
});

pub static BILLING_PERIOD_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("userId", SHARED100.clone()),
        ("email", SHARED102.clone()),
        ("subscriptionId", SHARED110.clone()),
        ("status", SHARED111.clone()),
        ("inactiveReason", SHARED112.clone()),
        ("currency", SHARED113.clone()),
        ("currentPeriodEnd", ISO_DATETIME_TO_DATE.clone()),
        ("cancelAt", SHARED131.clone()),
        ("endedAt", SHARED132.clone()),
    ])
    .id("BillingPeriodDto")
});

pub static SHARED131: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED132: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED133: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("total", number().describe("Matching rows, of which at most the first page is listed")),
        ("items", array(BILLING_PERIOD_DTO.clone())),
    ])
});

pub static SHARED134: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("total", number().describe("Matching rows, of which at most the first page is listed")),
        ("items", array(BILLING_RETENTION_DTO.clone())),
    ])
});

pub static BILLING_RETENTION_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("userId", SHARED100.clone()),
        ("email", SHARED102.clone()),
        ("subscriptionId", SHARED110.clone()),
        ("status", SHARED111.clone()),
        ("inactiveReason", SHARED112.clone()),
        ("currency", SHARED113.clone()),
        ("stoppedAt", ISO_DATETIME_TO_DATE.clone()),
        ("keptUntil", ISO_DATETIME_TO_DATE.clone()),
        ("deletedBy", ISO_DATETIME_TO_DATE.clone()),
        ("lastNotice", SHARED135.clone()),
    ])
    .id("BillingRetentionDto")
});

pub static SHARED135: LazyLock<Schema> = LazyLock::new(|| {
    object([
        (
            "kind",
            enumeration([
                "allowance_exceeded",
                "enabled",
                "reminder",
                "payment_failed",
                "payment_paused",
                "cancellation_scheduled",
                "cancellation_ended",
            ]),
        ),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
    ])
    .nullable()
});

pub static SHARED136: LazyLock<Schema> = LazyLock::new(|| {
    object([
        (
            "counts",
            array(object([
                (
                    "kind",
                    enumeration([
                        "allowance_exceeded",
                        "enabled",
                        "reminder",
                        "payment_failed",
                        "payment_paused",
                        "cancellation_scheduled",
                        "cancellation_ended",
                    ]),
                ),
                ("count", number()),
            ])),
        ),
        (
            "recent",
            object([
                ("total", number().describe("Matching rows, of which at most the first page is listed")),
                ("items", array(BILLING_NOTICE_DTO.clone())),
            ]),
        ),
    ])
});

pub static BILLING_NOTICE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("userId", SHARED100.clone()),
        ("email", SHARED102.clone()),
        ("id", SHARED137.clone()),
        ("kind", SHARED138.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
    ])
    .id("BillingNoticeDto")
});

pub static SHARED137: LazyLock<Schema> = LazyLock::new(uuid);

pub static SHARED138: LazyLock<Schema> = LazyLock::new(|| {
    enumeration([
        "allowance_exceeded",
        "enabled",
        "reminder",
        "payment_failed",
        "payment_paused",
        "cancellation_scheduled",
        "cancellation_ended",
    ])
});

pub static BILLING_PAYMENT_FAILURE_DETAILS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("enabled", SHARED139.clone()), ("unavailable", SHARED140.clone()), ("items", SHARED141.clone())])
        .id("BillingPaymentFailureDetailsDto")
});

pub static SHARED139: LazyLock<Schema> = LazyLock::new(|| {
    boolean().describe(
        "False when the provider is not configured, so nothing was looked \
up",
    )
});

pub static SHARED140: LazyLock<Schema> =
    LazyLock::new(|| number().describe("Subscriptions whose details the provider failed to return"));

pub static SHARED141: LazyLock<Schema> = LazyLock::new(|| array(BILLING_PAYMENT_FAILURE_DETAIL_DTO.clone()));

pub static BILLING_PAYMENT_FAILURE_DETAIL_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("subscriptionId", SHARED142.clone()),
        ("amountDue", SHARED143.clone()),
        ("currency", SHARED144.clone()),
        ("reason", SHARED145.clone()),
        ("card", SHARED146.clone()),
        ("needsAuthentication", SHARED147.clone()),
        ("paymentUrl", SHARED148.clone()),
    ])
    .id("BillingPaymentFailureDetailDto")
});

pub static SHARED142: LazyLock<Schema> = LazyLock::new(uuid);

pub static SHARED143: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED144: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED145: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED146: LazyLock<Schema> =
    LazyLock::new(|| object([("brand", string()), ("last4", string())]).nullable());

pub static SHARED147: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED148: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static USER_BILLING_CANCEL_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("reason", SHARED67.clone()), ("immediately", SHARED149.clone())]).id("UserBillingCancelDto")
});

pub static SHARED149: LazyLock<Schema> =
    LazyLock::new(|| boolean().describe("End now instead of at the end of the period"));

pub static USER_BILLING_ENTITLEMENT_CREATE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    strict_object([
        ("requiresSubscription", SHARED62.clone()),
        ("keepMinimum", SHARED64.clone()),
        ("endsAt", SHARED66.clone()),
        ("reason", SHARED67.clone()),
        ("emailTemplate", SHARED150.clone()),
        ("freeGigabytes", SHARED152.clone()),
    ])
    .refine(closures::keeps_minimum_with_subscription)
    .error("Keeping the base price requires a subscription")
    .id("UserBillingEntitlementCreateDto")
});

pub static SHARED150: LazyLock<Schema> =
    LazyLock::new(|| SHARED151.optional().describe("Send this message to the user. Omit to grant silently."));

pub static SHARED151: LazyLock<Schema> = LazyLock::new(|| enumeration(["generic", "thank_you"]));

pub static SHARED152: LazyLock<Schema> =
    LazyLock::new(|| SHARED74.optional().describe("Whole GB of free storage. Omit for unlimited storage."));

pub static USER_BILLING_ENTITLEMENT_CREATED_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED69.clone()),
        ("userId", SHARED70.clone()),
        ("email", SHARED71.clone()),
        ("domain", SHARED72.clone()),
        ("freeGigabytes", SHARED73.clone()),
        ("requiresSubscription", SHARED75.clone()),
        ("keepMinimum", SHARED76.clone()),
        ("endsAt", SHARED77.clone()),
        ("revokedAt", SHARED78.clone()),
        ("revokedBy", SHARED79.clone()),
        ("reason", SHARED80.clone()),
        ("createdBy", SHARED81.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
        ("emailStatus", SHARED153.clone()),
    ])
    .id("UserBillingEntitlementCreatedDto")
});

pub static SHARED153: LazyLock<Schema> =
    LazyLock::new(|| SHARED154.optional().describe("Outcome of the requested email. Omitted for silent grants."));

pub static SHARED154: LazyLock<Schema> = LazyLock::new(|| enumeration(["queued", "skipped", "failed"]));

pub static USER_BILLING_ENTITLEMENTS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("familyOwnerId", SHARED155.clone()), ("current", SHARED157.clone()), ("entitlements", SHARED159.clone())])
        .id("UserBillingEntitlementsDto")
});

pub static SHARED155: LazyLock<Schema> = LazyLock::new(|| {
    SHARED156.optional().describe("When present, the family owner's grants determine current storage.")
});

pub static SHARED156: LazyLock<Schema> = LazyLock::new(uuid);

pub static SHARED157: LazyLock<Schema> =
    LazyLock::new(|| SHARED158.nullable().describe("This user's largest eligible free storage allowance, if any"));

pub static SHARED158: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("endsAt", ISO_DATETIME_TO_DATE.nullable()),
        ("freeGigabytes", SHARED74.optional()),
        ("overQuota", boolean().optional()),
        ("requiresSubscription", boolean().optional()),
        ("keepMinimum", boolean().optional()),
        ("minimumWaivedGigabytes", SHARED74.optional()),
        ("minimumWaivedUntil", ISO_DATETIME_TO_DATE.optional()),
    ])
});

pub static SHARED159: LazyLock<Schema> = LazyLock::new(|| {
    array(BILLING_ENTITLEMENT_DTO.clone()).describe("This user's own entitlements and their domain's")
});

pub static USER_BILLING_PROVIDER_URL_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("url", SHARED160.clone())]).id("UserBillingProviderUrlDto"));

pub static SHARED160: LazyLock<Schema> = LazyLock::new(url);

pub static USER_BILLING_REASON_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("reason", SHARED67.clone())]).id("UserBillingReasonDto"));

pub static USER_BILLING_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("billing", SHARED161.clone())]).id("UserBillingResponseDto"));

pub static SHARED161: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("provider", enumeration(["stripe", "fake"])),
        ("providerCustomerId", string()),
        (
            "subscription",
            object([
                ("status", enumeration(["new", "active", "inactive"])),
                ("route", enumeration(["provider_merchant", "self_managed"])),
                ("currentPeriodEnd", ISO_DATETIME_TO_DATE.clone()),
                ("cancelAt", ISO_DATETIME_TO_DATE.nullable()),
                ("endedAt", ISO_DATETIME_TO_DATE.nullable()),
            ])
            .nullable(),
        ),
        (
            "usage",
            array(object([
                ("day", ISO_DATETIME_TO_DATE.clone()),
                ("megabyteMonths", number()),
                ("reportedAt", ISO_DATETIME_TO_DATE.nullable()),
                ("reportAttempts", number()),
                ("lastReportError", string().nullable()),
            ])),
        ),
        (
            "statements",
            array(object([
                ("providerInvoiceId", string()),
                ("status", string()),
                ("total", number()),
                ("currency", string()),
                ("periodEnd", ISO_DATETIME_TO_DATE.clone()),
            ])),
        ),
        (
            "statusChanges",
            array(object([
                ("id", uuid()),
                ("toStatus", enumeration(["new", "active", "inactive"])),
                ("reason", string()),
                ("changedAt", ISO_DATETIME_TO_DATE.clone()),
            ])),
        ),
        (
            "providerEvents",
            array(object([
                ("providerEventId", string()),
                ("type", string()),
                ("occurredAt", ISO_DATETIME_TO_DATE.clone()),
            ])),
        ),
    ])
    .nullable()
});

pub static COLUMBO_INVESTIGATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("userId", SHARED162.clone()), ("prompt", SHARED163.clone())]).id("ColumboInvestigateRequestDto")
});

pub static SHARED162: LazyLock<Schema> = LazyLock::new(uuid);

pub static SHARED163: LazyLock<Schema> = LazyLock::new(|| string().max(2000.0));

pub static COLUMBO_INVESTIGATION_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED164.clone()),
        ("status", SHARED165.clone()),
        ("note", SHARED166.clone()),
        ("queries", SHARED167.clone()),
        ("error", SHARED168.clone()),
        ("toolCalls", SHARED169.clone()),
        ("promptTokens", SHARED170.clone()),
        ("completionTokens", SHARED171.clone()),
    ])
    .id("ColumboInvestigationDto")
});

pub static SHARED164: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED165: LazyLock<Schema> = LazyLock::new(|| enumeration(["running", "done", "failed"]));

pub static SHARED166: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED167: LazyLock<Schema> = LazyLock::new(|| array(string()));

pub static SHARED168: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED169: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED170: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED171: LazyLock<Schema> = LazyLock::new(number);

pub static CONNECTION_ADMIN_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED172.clone()),
        ("userId", SHARED173.clone()),
        ("type", SHARED174.clone()),
        ("name", SHARED175.clone()),
        ("clientName", SHARED176.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
        ("lastSeenAt", SHARED177.clone()),
    ])
    .id("ConnectionAdminDto")
});

pub static SHARED172: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED173: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED174: LazyLock<Schema> =
    LazyLock::new(|| string().describe("immich | standalone | restic | macos | windows | linux"));

pub static SHARED175: LazyLock<Schema> =
    LazyLock::new(|| string().describe("User-facing label; the user can rename it."));

pub static SHARED176: LazyLock<Schema> = LazyLock::new(|| {
    string().describe(
        "Instance identifier the client sent at device login (e.g. a hostname); \
never changes.",
    )
});

pub static SHARED177: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static CONNECTION_LIST_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("connections", SHARED178.clone())]).id("ConnectionListResponseDto"));

pub static SHARED178: LazyLock<Schema> = LazyLock::new(|| array(CONNECTION_ADMIN_DTO.clone()));

pub static DISCORD_INVITE_BATCH_CANCEL_QUERY_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("revokeUnused", SHARED179.clone())]).id("DiscordInviteBatchCancelQueryDto"));

pub static SHARED179: LazyLock<Schema> =
    LazyLock::new(|| SHARED180.optional().describe("Also delete the batch’s unredeemed claims"));

pub static SHARED180: LazyLock<Schema> = LazyLock::new(|| enumeration(["true", "false"]));

pub static DISCORD_INVITE_BATCH_CANCEL_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("batch", DISCORD_INVITE_BATCH_DTO.clone()), ("revokedClaims", SHARED190.clone())])
        .id("DiscordInviteBatchCancelResponseDto")
});

pub static DISCORD_INVITE_BATCH_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED181.clone()),
        ("guildId", SHARED182.clone()),
        ("channelId", SHARED183.clone()),
        ("messageId", SHARED184.clone()),
        ("maxClaims", SHARED185.clone()),
        ("claimed", SHARED186.clone()),
        ("used", SHARED187.clone()),
        ("createdByDiscordUserId", SHARED188.clone()),
        ("cancelledAt", SHARED189.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
    ])
    .id("DiscordInviteBatchDto")
});

pub static SHARED181: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED182: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED183: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED184: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED185: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED186: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED187: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED188: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED189: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED190: LazyLock<Schema> =
    LazyLock::new(|| number().describe("Unredeemed claims deleted by --revoke-unused"));

pub static DISCORD_INVITE_BATCH_LIST_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("items", SHARED191.clone())]).id("DiscordInviteBatchListResponseDto"));

pub static SHARED191: LazyLock<Schema> = LazyLock::new(|| array(DISCORD_INVITE_BATCH_DTO.clone()));

pub static DISCORD_INVITE_CLAIM_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED192.clone()),
        ("discordUserId", SHARED193.clone()),
        ("discordUsername", SHARED194.clone()),
        ("batchId", SHARED195.clone()),
        ("inviteUsed", SHARED196.clone()),
        ("inviteUsedAt", SHARED197.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
    ])
    .id("DiscordInviteClaimDto")
});

pub static SHARED192: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED193: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED194: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED195: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED196: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED197: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static DISCORD_INVITE_CLAIM_LIST_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("items", SHARED198.clone())]).id("DiscordInviteClaimListResponseDto"));

pub static SHARED198: LazyLock<Schema> = LazyLock::new(|| array(DISCORD_INVITE_CLAIM_DTO.clone()));

pub static FAMILY_ADMIN_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED199.clone()),
        ("ownerId", SHARED200.clone()),
        ("members", SHARED201.clone()),
        ("invites", SHARED206.clone()),
    ])
    .id("FamilyAdminDto")
});

pub static SHARED199: LazyLock<Schema> = LazyLock::new(|| string().describe("Billing account id"));

pub static SHARED200: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED201: LazyLock<Schema> = LazyLock::new(|| array(FAMILY_MEMBER_ADMIN_DTO.clone()));

pub static FAMILY_MEMBER_ADMIN_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("userId", SHARED202.clone()),
        ("name", SHARED203.clone()),
        ("email", SHARED204.clone()),
        ("joinedAt", ISO_DATETIME_TO_DATE.clone()),
        ("isOwner", SHARED205.clone()),
    ])
    .id("FamilyMemberAdminDto")
});

pub static SHARED202: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED203: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED204: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED205: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED206: LazyLock<Schema> = LazyLock::new(|| array(FAMILY_INVITE_ADMIN_DTO.clone()));

pub static FAMILY_INVITE_ADMIN_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED207.clone()),
        ("email", SHARED208.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
        ("expiresAt", ISO_DATETIME_TO_DATE.clone()),
    ])
    .id("FamilyInviteAdminDto")
});

pub static SHARED207: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED208: LazyLock<Schema> = LazyLock::new(string);

pub static USER_FAMILY_LIFT_WAIT_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("reason", SHARED67.clone())]).id("UserFamilyLiftWaitRequestDto"));

pub static USER_FAMILY_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("family", SHARED209.clone()), ("rejoinAvailableAt", SHARED210.clone())]).id("UserFamilyResponseDto")
});

pub static SHARED209: LazyLock<Schema> =
    LazyLock::new(|| FAMILY_ADMIN_DTO.nullable().describe("Null when the user has no billing account membership"));

pub static SHARED210: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static FEATURE_ENABLE_BATCH_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("count", SHARED211.clone())]).id("FeatureEnableBatchRequestDto"));

pub static SHARED211: LazyLock<Schema> =
    LazyLock::new(|| int().min(1.0).max(500.0).describe("Enable for this many not-yet-overridden users, oldest first"));

pub static FEATURE_ENABLE_BATCH_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("enabled", SHARED212.clone())]).id("FeatureEnableBatchResponseDto"));

pub static SHARED212: LazyLock<Schema> = LazyLock::new(|| array(FEATURE_USER_DTO.clone()));

pub static FEATURE_USER_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("userId", SHARED213.clone()),
        ("email", SHARED214.clone()),
        ("value", SHARED215.clone()),
        ("setBy", SHARED216.clone()),
        ("reason", SHARED217.clone()),
        ("updatedAt", ISO_DATETIME_TO_DATE.clone()),
    ])
    .id("FeatureUserDto")
});

pub static SHARED213: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED214: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED215: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED216: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED217: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static FEATURE_FLAG_DEF_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("key", SHARED218.clone()),
        ("default", SHARED219.clone()),
        ("stage", SHARED220.clone()),
        ("description", SHARED221.clone()),
        ("since", SHARED222.clone()),
        ("overrides", SHARED223.clone()),
    ])
    .id("FeatureFlagDefDto")
});

pub static SHARED218: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED219: LazyLock<Schema> =
    LazyLock::new(|| boolean().describe("Registry default when no override exists"));

pub static SHARED220: LazyLock<Schema> = LazyLock::new(|| string().describe("experimental | beta | ga | retired"));

pub static SHARED221: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED222: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED223: LazyLock<Schema> =
    LazyLock::new(|| number().describe("Number of users with an override for this flag"));

pub static FEATURE_FLAG_LIST_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("flags", SHARED224.clone())]).id("FeatureFlagListResponseDto"));

pub static SHARED224: LazyLock<Schema> = LazyLock::new(|| array(FEATURE_FLAG_DEF_DTO.clone()));

pub static FEATURE_OVERRIDE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("flag", SHARED225.clone()),
        ("value", SHARED226.clone()),
        ("setBy", SHARED227.clone()),
        ("reason", SHARED228.clone()),
        ("updatedAt", ISO_DATETIME_TO_DATE.clone()),
    ])
    .id("FeatureOverrideDto")
});

pub static SHARED225: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED226: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED227: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED228: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static FEATURE_OVERRIDE_SET_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("value", SHARED229.clone()), ("reason", SHARED230.clone())]).id("FeatureOverrideSetRequestDto")
});

pub static SHARED229: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED230: LazyLock<Schema> = LazyLock::new(|| SHARED36.max(500.0).optional());

pub static FEATURE_USERS_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("items", SHARED231.clone())]).id("FeatureUsersResponseDto"));

pub static SHARED231: LazyLock<Schema> = LazyLock::new(|| array(FEATURE_USER_DTO.clone()));

pub static USER_FEATURES_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("features", SHARED232.clone()), ("overrides", SHARED235.clone()), ("testingGroups", SHARED236.clone())])
        .id("UserFeaturesResponseDto")
});

pub static SHARED232: LazyLock<Schema> = LazyLock::new(|| {
    record(SHARED233.clone(), SHARED234.clone()).describe(
        "Resolved flags: override, else on when a testing group grants \
it, else registry default",
    )
});

pub static SHARED233: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED234: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED235: LazyLock<Schema> = LazyLock::new(|| array(FEATURE_OVERRIDE_DTO.clone()));

pub static SHARED236: LazyLock<Schema> = LazyLock::new(|| array(USER_TESTING_GROUP_DTO.clone()));

pub static USER_TESTING_GROUP_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("id", SHARED237.clone()), ("name", SHARED238.clone()), ("grantedFlags", SHARED239.clone())])
        .id("UserTestingGroupDto")
});

pub static SHARED237: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED238: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED239: LazyLock<Schema> =
    LazyLock::new(|| array(SHARED240.clone()).describe("Registered flags this group turns on"));

pub static SHARED240: LazyLock<Schema> = LazyLock::new(string);

pub static INVITE_CODE_CREATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("name", SHARED241.clone()),
        ("code", SHARED242.clone()),
        ("maxUses", SHARED244.clone()),
        ("expiresAt", SHARED246.clone()),
    ])
    .id("InviteCodeCreateRequestDto")
});

pub static SHARED241: LazyLock<Schema> = LazyLock::new(|| SHARED36.min(1.0).max(100.0));

pub static SHARED242: LazyLock<Schema> = LazyLock::new(|| {
    SHARED243.optional().describe(
        "Custom code (6–32 letters, digits or dashes); generated when \
omitted",
    )
});

pub static SHARED243: LazyLock<Schema> =
    LazyLock::new(|| string().trim().to_upper_case().regex(r#"^[A-Z0-9-]{6,32}$"#, ""));

pub static SHARED244: LazyLock<Schema> = LazyLock::new(|| SHARED245.optional().describe("Unlimited when omitted"));

pub static SHARED245: LazyLock<Schema> = LazyLock::new(|| int().min(1.0).max(2147483647.0));

pub static SHARED246: LazyLock<Schema> =
    LazyLock::new(|| ISO_DATETIME_TO_DATE.optional().describe("Never expires when omitted"));

pub static INVITE_CODE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED247.clone()),
        ("name", SHARED248.clone()),
        ("code", SHARED249.clone()),
        ("inviteUrl", SHARED250.clone()),
        ("maxUses", SHARED251.clone()),
        ("uses", SHARED252.clone()),
        ("expiresAt", SHARED253.clone()),
        ("revokedAt", SHARED254.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
    ])
    .id("InviteCodeDto")
});

pub static SHARED247: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED248: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED249: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED250: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED251: LazyLock<Schema> = LazyLock::new(|| number().nullable());

pub static SHARED252: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED253: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED254: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static INVITE_CODE_GET_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("inviteCode", INVITE_CODE_DTO.clone()), ("redemptions", SHARED255.clone())]).id("InviteCodeGetResponseDto")
});

pub static SHARED255: LazyLock<Schema> = LazyLock::new(|| array(INVITE_CODE_REDEMPTION_DTO.clone()));

pub static INVITE_CODE_REDEMPTION_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("userId", SHARED256.clone()), ("email", SHARED258.clone()), ("createdAt", ISO_DATETIME_TO_DATE.clone())])
        .id("InviteCodeRedemptionDto")
});

pub static SHARED256: LazyLock<Schema> =
    LazyLock::new(|| SHARED257.nullable().describe("Null once the account is deleted; the use still counts"));

pub static SHARED257: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED258: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static INVITE_CODE_LIST_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("items", SHARED259.clone())]).id("InviteCodeListResponseDto"));

pub static SHARED259: LazyLock<Schema> = LazyLock::new(|| array(INVITE_CODE_DTO.clone()));

pub static INVITE_CODE_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("inviteCode", INVITE_CODE_DTO.clone())]).id("InviteCodeResponseDto"));

pub static REPOSITORY_ADMIN_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED260.clone()),
        ("name", SHARED261.clone()),
        ("worm", SHARED262.clone()),
        ("siteCode", SHARED263.clone()),
        ("storageClusterCode", SHARED264.clone()),
        ("connectionId", SHARED265.clone()),
        ("connectionType", SHARED266.clone()),
        ("user", REPOSITORY_OWNER_DTO.clone()),
        ("metrics", REPOSITORY_METRICS_DTO.clone()),
    ])
    .id("RepositoryAdminDto")
});

pub static SHARED260: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED261: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED262: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED263: LazyLock<Schema> = LazyLock::new(|| string().describe("Stable internal site code"));

pub static SHARED264: LazyLock<Schema> =
    LazyLock::new(|| string().describe("Stable, globally unique internal storage cluster code"));

pub static SHARED265: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED266: LazyLock<Schema> = LazyLock::new(string);

pub static REPOSITORY_OWNER_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED267.clone()),
        ("name", SHARED268.clone()),
        ("email", SHARED269.clone()),
        ("disabled", SHARED270.clone()),
    ])
    .id("RepositoryOwnerDto")
});

pub static SHARED267: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED268: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED269: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED270: LazyLock<Schema> = LazyLock::new(boolean);

pub static REPOSITORY_METRICS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("sizeBytes", SHARED271.clone()),
        ("lastStarted", SHARED272.clone()),
        ("lastBackup", SHARED273.clone()),
        ("lastBackupStatus", SHARED274.clone()),
        ("lastBackupDuration", SHARED275.clone()),
    ])
    .id("RepositoryMetricsDto")
});

pub static SHARED271: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED272: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED273: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED274: LazyLock<Schema> = LazyLock::new(|| BACKUP_STATUS.nullable());

pub static BACKUP_STATUS: LazyLock<Schema> = LazyLock::new(|| {
    enumeration(["incomplete", "complete", "warn", "failed", "cancelled", "skipped"]).id("BackupStatus")
});

pub static SHARED275: LazyLock<Schema> = LazyLock::new(|| number().nullable());

pub static REPOSITORY_CREATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("name", SHARED276.clone()),
        ("userId", SHARED277.clone()),
        ("worm", SHARED279.clone()),
        ("site", SHARED280.clone()),
        ("connectionType", SHARED282.clone()),
    ])
    .id("RepositoryCreateRequestDto")
});

pub static SHARED276: LazyLock<Schema> = LazyLock::new(|| SHARED36.max(255.0));

pub static SHARED277: LazyLock<Schema> =
    LazyLock::new(|| SHARED278.optional().describe("Owner; defaults to the admin service user"));

pub static SHARED278: LazyLock<Schema> = LazyLock::new(uuid);

pub static SHARED279: LazyLock<Schema> = LazyLock::new(|| boolean().optional());

pub static SHARED280: LazyLock<Schema> = LazyLock::new(|| {
    SHARED281.optional().describe(
        "Internal site code to place the repository in; defaults to the \
topology default site",
    )
});

pub static SHARED281: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED282: LazyLock<Schema> = LazyLock::new(|| {
    SHARED283.optional().describe(
        "Connection type for the owning connection; defaults to 'restic' \
(manual use)",
    )
});

pub static SHARED283: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["immich", "standalone", "restic", "macos", "windows", "linux"]));

pub static REPOSITORY_CREATE_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("repository", REPOSITORY_ADMIN_DTO.clone())]).id("RepositoryCreateResponseDto"));

pub static REPOSITORY_GET_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("repository", REPOSITORY_ADMIN_DTO.clone())]).id("RepositoryGetResponseDto"));

pub static REPOSITORY_LIST_QUERY_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("cursor", SHARED15.clone()),
        ("limit", SHARED16.clone()),
        ("userId", SHARED284.clone()),
        ("q", SHARED285.clone()),
        ("connectionType", SHARED287.clone()),
        ("siteCode", SHARED288.clone()),
        ("worm", SHARED289.clone()),
        ("status", SHARED290.clone()),
        ("sort", REPOSITORY_SORT_FIELD.clone()),
        ("order", SHARED293.clone()),
    ])
    .id("RepositoryListQueryDto")
});

pub static SHARED284: LazyLock<Schema> = LazyLock::new(|| uuid().optional());

pub static SHARED285: LazyLock<Schema> =
    LazyLock::new(|| SHARED286.optional().describe("Matches the repository name or owner email (substring)"));

pub static SHARED286: LazyLock<Schema> = LazyLock::new(|| SHARED36.max(200.0));

pub static SHARED287: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["immich", "standalone", "restic", "macos", "windows", "linux"]).optional());

pub static SHARED288: LazyLock<Schema> = LazyLock::new(|| SHARED36.max(100.0).optional());

pub static SHARED289: LazyLock<Schema> = LazyLock::new(|| enumeration(["true", "false"]).optional());

pub static SHARED290: LazyLock<Schema> = LazyLock::new(|| {
    SHARED291.optional().describe(
        "Last backup status; 'none' matches repositories that never reported \
a backup",
    )
});

pub static SHARED291: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["incomplete", "complete", "warn", "failed", "cancelled", "skipped", "none"]));

pub static REPOSITORY_SORT_FIELD: LazyLock<Schema> = LazyLock::new(|| {
    SHARED292.optional().meta(JsObject::new().with("id", "RepositorySortField").with("default", "name"))
});

pub static SHARED292: LazyLock<Schema> = LazyLock::new(|| enumeration(["name", "size", "lastBackup"]));

pub static SHARED293: LazyLock<Schema> =
    LazyLock::new(|| SORT_ORDER.optional().meta(JsObject::new().with("default", "asc")));

pub static SORT_ORDER: LazyLock<Schema> = LazyLock::new(|| enumeration(["asc", "desc"]).id("SortOrder"));

pub static REPOSITORY_LIST_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("items", SHARED294.clone()), ("nextCursor", SHARED295.clone())]).id("RepositoryListResponseDto")
});

pub static SHARED294: LazyLock<Schema> = LazyLock::new(|| array(REPOSITORY_ADMIN_DTO.clone()));

pub static SHARED295: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static REPOSITORY_UPDATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("name", SHARED296.clone()), ("worm", SHARED297.clone())]).id("RepositoryUpdateRequestDto")
});

pub static SHARED296: LazyLock<Schema> = LazyLock::new(|| SHARED276.optional());

pub static SHARED297: LazyLock<Schema> = LazyLock::new(|| boolean().optional());

pub static REPOSITORY_UPDATE_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("repository", REPOSITORY_ADMIN_DTO.clone())]).id("RepositoryUpdateResponseDto"));

pub static REPOSITORY_URL_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("url", SHARED298.clone())]).id("RepositoryUrlResponseDto"));

pub static SHARED298: LazyLock<Schema> = LazyLock::new(string);

pub static SESSION_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("id", SHARED299.clone()), ("userId", SHARED300.clone())]).id("SessionDto"));

pub static SHARED299: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED300: LazyLock<Schema> = LazyLock::new(string);

pub static SESSION_LIST_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("items", SHARED301.clone())]).id("SessionListResponseDto"));

pub static SHARED301: LazyLock<Schema> = LazyLock::new(|| array(SESSION_DTO.clone()));

pub static SETTINGS_ENTRY_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("scope", SHARED302.clone()),
        ("value", SETTINGS_VALUE_DTO.clone()),
        ("updatedAt", ISO_DATETIME_TO_DATE.clone()),
    ])
    .id("SettingsEntryDto")
});

pub static SHARED302: LazyLock<Schema> =
    LazyLock::new(|| string().describe("'global', 'site:<code>' or 'cluster:<code>'"));

pub static SETTINGS_VALUE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("restic_pack_size_mib", SHARED303.clone()), ("connections_math", SHARED304.clone())])
        .id("SettingsValueDto")
});

pub static SHARED303: LazyLock<Schema> = LazyLock::new(|| number().optional());

pub static SHARED304: LazyLock<Schema> = LazyLock::new(|| {
    SHARED305.optional().describe(
        "Client-evaluated expression: integers, cores, min, max, + - * \
/",
    )
});

pub static SHARED305: LazyLock<Schema> = LazyLock::new(string);

pub static SETTINGS_ENTRY_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("entry", SETTINGS_ENTRY_DTO.clone())]).id("SettingsEntryResponseDto"));

pub static SETTINGS_LIST_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("settings", SHARED306.clone())]).id("SettingsListResponseDto"));

pub static SHARED306: LazyLock<Schema> = LazyLock::new(|| array(SETTINGS_ENTRY_DTO.clone()));

pub static STATS_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("users", USER_STATS_DTO.clone()), ("repositories", REPOSITORY_STATS_DTO.clone())]).id("StatsResponseDto")
});

pub static USER_STATS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("total", SHARED307.clone()),
        ("disabled", SHARED308.clone()),
        ("createdLastWeek", SHARED309.clone()),
        ("createdLastMonth", SHARED310.clone()),
    ])
    .id("UserStatsDto")
});

pub static SHARED307: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED308: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED309: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED310: LazyLock<Schema> = LazyLock::new(number);

pub static REPOSITORY_STATS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("total", SHARED311.clone()),
        ("sizeBytes", SHARED312.clone()),
        ("byConnectionType", SHARED313.clone()),
        ("siteCodes", SHARED317.clone()),
    ])
    .id("RepositoryStatsDto")
});

pub static SHARED311: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED312: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED313: LazyLock<Schema> = LazyLock::new(|| array(REPOSITORY_TYPE_STATS_DTO.clone()));

pub static REPOSITORY_TYPE_STATS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("connectionType", SHARED314.clone()), ("count", SHARED315.clone()), ("sizeBytes", SHARED316.clone())])
        .id("RepositoryTypeStatsDto")
});

pub static SHARED314: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED315: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED316: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED317: LazyLock<Schema> = LazyLock::new(|| array(string()));

pub static SUPPORT_LOG_SESSION_ADMIN_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED318.clone()),
        ("userId", SHARED319.clone()),
        ("connectionId", SHARED320.clone()),
        ("jobId", SHARED321.clone()),
        ("jobName", SHARED322.clone()),
        ("includesPaths", SHARED323.clone()),
        ("clientVersion", SHARED324.clone()),
        ("lineCount", SHARED325.clone()),
        ("byteCount", SHARED326.clone()),
        ("batchCount", SHARED327.clone()),
        ("droppedLineCount", SHARED328.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
        ("lastBatchAt", SHARED329.clone()),
        ("finishedAt", SHARED330.clone()),
    ])
    .id("SupportLogSessionAdminDto")
});

pub static SHARED318: LazyLock<Schema> = LazyLock::new(|| {
    string().describe("The support code shown to the user; search VictoriaLogs for support_session:<id>")
});

pub static SHARED319: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED320: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED321: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED322: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED323: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED324: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED325: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED326: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED327: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED328: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED329: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED330: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SUPPORT_LOG_SESSION_LIST_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("sessions", SHARED331.clone())]).id("SupportLogSessionListResponseDto"));

pub static SHARED331: LazyLock<Schema> = LazyLock::new(|| array(SUPPORT_LOG_SESSION_ADMIN_DTO.clone()));

pub static TESTING_GROUP_CREATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("name", SHARED332.clone()),
        ("description", SHARED333.clone()),
        ("stage", SHARED334.clone()),
        ("flags", SHARED335.clone()),
        ("discordTesterRole", SHARED337.clone()),
    ])
    .id("TestingGroupCreateRequestDto")
});

pub static SHARED332: LazyLock<Schema> = LazyLock::new(|| SHARED36.min(1.0).max(100.0));

pub static SHARED333: LazyLock<Schema> = LazyLock::new(|| SHARED36.max(500.0).nullable().optional());

pub static SHARED334: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["experimental", "beta", "ga"]).nullable().optional());

pub static SHARED335: LazyLock<Schema> = LazyLock::new(|| array(SHARED336.clone()).max(100.0).optional());

pub static SHARED336: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED337: LazyLock<Schema> = LazyLock::new(|| boolean().optional());

pub static TESTING_GROUP_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED338.clone()),
        ("name", SHARED339.clone()),
        ("description", SHARED340.clone()),
        ("stage", SHARED341.clone()),
        ("flags", SHARED343.clone()),
        ("grantedFlags", SHARED345.clone()),
        ("discordTesterRole", SHARED347.clone()),
        ("memberCount", SHARED348.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
        ("updatedAt", ISO_DATETIME_TO_DATE.clone()),
    ])
    .id("TestingGroupDto")
});

pub static SHARED338: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED339: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED340: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED341: LazyLock<Schema> =
    LazyLock::new(|| SHARED342.nullable().describe("Grants every flag at this stage or a riper one"));

pub static SHARED342: LazyLock<Schema> = LazyLock::new(|| enumeration(["experimental", "beta", "ga"]));

pub static SHARED343: LazyLock<Schema> =
    LazyLock::new(|| array(SHARED344.clone()).describe("Flags granted on top of the stage"));

pub static SHARED344: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED345: LazyLock<Schema> =
    LazyLock::new(|| array(SHARED346.clone()).describe("Registered flags the group turns on right now"));

pub static SHARED346: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED347: LazyLock<Schema> =
    LazyLock::new(|| boolean().describe("Members with a linked Discord account get the tester role"));

pub static SHARED348: LazyLock<Schema> = LazyLock::new(number);

pub static TESTING_GROUP_GET_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("group", TESTING_GROUP_DTO.clone()), ("members", SHARED349.clone()), ("inviteLinks", SHARED356.clone())])
        .id("TestingGroupGetResponseDto")
});

pub static SHARED349: LazyLock<Schema> = LazyLock::new(|| array(TESTING_GROUP_MEMBER_DTO.clone()));

pub static TESTING_GROUP_MEMBER_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("userId", SHARED350.clone()),
        ("email", SHARED351.clone()),
        ("name", SHARED352.clone()),
        ("addedBy", SHARED353.clone()),
        ("inviteLinkId", SHARED354.clone()),
        ("inviteLinkLabel", SHARED355.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
    ])
    .id("TestingGroupMemberDto")
});

pub static SHARED350: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED351: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED352: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED353: LazyLock<Schema> =
    LazyLock::new(|| string().describe("Admin sub, or invite-link when the user joined through a link"));

pub static SHARED354: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED355: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED356: LazyLock<Schema> = LazyLock::new(|| array(TESTING_GROUP_INVITE_LINK_DTO.clone()));

pub static TESTING_GROUP_INVITE_LINK_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED357.clone()),
        ("label", SHARED358.clone()),
        ("inviteUrl", SHARED359.clone()),
        ("maxUses", SHARED360.clone()),
        ("uses", SHARED361.clone()),
        ("expiresAt", SHARED362.clone()),
        ("revokedAt", SHARED363.clone()),
        ("createdBy", SHARED364.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
    ])
    .id("TestingGroupInviteLinkDto")
});

pub static SHARED357: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED358: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED359: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED360: LazyLock<Schema> = LazyLock::new(|| number().nullable());

pub static SHARED361: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED362: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED363: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED364: LazyLock<Schema> = LazyLock::new(string);

pub static TESTING_GROUP_INVITE_LINK_CREATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("label", SHARED365.clone()), ("maxUses", SHARED367.clone()), ("expiresAt", SHARED369.clone())])
        .id("TestingGroupInviteLinkCreateRequestDto")
});

pub static SHARED365: LazyLock<Schema> =
    LazyLock::new(|| SHARED366.optional().describe("Internal note, e.g. where the link was shared"));

pub static SHARED366: LazyLock<Schema> = LazyLock::new(|| SHARED36.max(100.0));

pub static SHARED367: LazyLock<Schema> = LazyLock::new(|| SHARED368.optional().describe("Unlimited when omitted"));

pub static SHARED368: LazyLock<Schema> = LazyLock::new(|| int().min(1.0).max(2147483647.0));

pub static SHARED369: LazyLock<Schema> =
    LazyLock::new(|| ISO_DATETIME_TO_DATE.optional().describe("Never expires when omitted"));

pub static TESTING_GROUP_INVITE_LINK_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("inviteLink", TESTING_GROUP_INVITE_LINK_DTO.clone())]).id("TestingGroupInviteLinkResponseDto")
});

pub static TESTING_GROUP_LIST_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("items", SHARED370.clone())]).id("TestingGroupListResponseDto"));

pub static SHARED370: LazyLock<Schema> = LazyLock::new(|| array(TESTING_GROUP_DTO.clone()));

pub static TESTING_GROUP_MEMBERS_ADD_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("userIds", SHARED371.clone()), ("notify", SHARED373.clone())]).id("TestingGroupMembersAddRequestDto")
});

pub static SHARED371: LazyLock<Schema> = LazyLock::new(|| array(SHARED372.clone()).min(1.0).max(500.0));

pub static SHARED372: LazyLock<Schema> = LazyLock::new(uuid);

pub static SHARED373: LazyLock<Schema> = LazyLock::new(|| boolean().describe("Email each newly added member"));

pub static TESTING_GROUP_MEMBERS_ADD_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("added", SHARED374.clone()), ("notified", SHARED376.clone())]).id("TestingGroupMembersAddResponseDto")
});

pub static SHARED374: LazyLock<Schema> =
    LazyLock::new(|| array(SHARED375.clone()).describe("User ids that were not members yet"));

pub static SHARED375: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED376: LazyLock<Schema> = LazyLock::new(|| number().describe("Newly added members the email reached"));

pub static TESTING_GROUP_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("group", TESTING_GROUP_DTO.clone())]).id("TestingGroupResponseDto"));

pub static TESTING_GROUP_UPDATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("name", SHARED377.clone()),
        ("description", SHARED378.clone()),
        ("stage", SHARED334.clone()),
        ("flags", SHARED335.clone()),
        ("discordTesterRole", SHARED337.clone()),
    ])
    .id("TestingGroupUpdateRequestDto")
});

pub static SHARED377: LazyLock<Schema> = LazyLock::new(|| SHARED36.min(1.0).max(100.0).optional());

pub static SHARED378: LazyLock<Schema> = LazyLock::new(|| SHARED36.max(500.0).nullable().optional());

pub static USER_ACCOUNT_DELETION_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("reason", SHARED67.clone()), ("deleteFromAuthProvider", SHARED379.clone())])
        .id("UserAccountDeletionRequestDto")
});

pub static SHARED379: LazyLock<Schema> =
    LazyLock::new(|| boolean().describe("Also delete the account at the identity provider (Clerk)"));

pub static USER_DISCORD_LINK_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("discordUserId", SHARED380.clone()),
        ("discordUsername", SHARED381.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
    ])
    .id("UserDiscordLinkDto")
});

pub static SHARED380: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED381: LazyLock<Schema> = LazyLock::new(string);

pub static USER_DISCORD_LINK_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("discordUserId", SHARED382.clone()), ("discordUsername", SHARED383.clone())])
        .id("UserDiscordLinkRequestDto")
});

pub static SHARED382: LazyLock<Schema> = LazyLock::new(|| string().max(64.0));

pub static SHARED383: LazyLock<Schema> = LazyLock::new(|| SHARED36.max(120.0).optional());

pub static USER_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED384.clone()),
        ("sub", SHARED385.clone()),
        ("name", SHARED386.clone()),
        ("email", SHARED387.clone()),
        ("disabled", SHARED388.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
        ("deletionRequestedAt", SHARED389.clone()),
    ])
    .id("UserDto")
});

pub static SHARED384: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED385: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED386: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED387: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED388: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED389: LazyLock<Schema> = LazyLock::new(|| {
    ISO_DATETIME_TO_DATE.nullable().describe("Set once staff asked to delete the account and its data")
});

pub static USER_GET_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("user", USER_DTO.clone()), ("discordLink", SHARED390.clone())]).id("UserGetResponseDto"));

pub static SHARED390: LazyLock<Schema> = LazyLock::new(|| USER_DISCORD_LINK_DTO.nullable());

pub static USER_LIST_QUERY_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("cursor", SHARED15.clone()),
        ("limit", SHARED16.clone()),
        ("q", SHARED391.clone()),
        ("sort", USER_SORT_FIELD.clone()),
        ("order", SHARED394.clone()),
    ])
    .id("UserListQueryDto")
});

pub static SHARED391: LazyLock<Schema> =
    LazyLock::new(|| SHARED392.optional().describe("Matches email or name (substring) or sub (exact)"));

pub static SHARED392: LazyLock<Schema> = LazyLock::new(|| SHARED36.max(200.0));

pub static USER_SORT_FIELD: LazyLock<Schema> = LazyLock::new(|| {
    SHARED393.optional().meta(JsObject::new().with("id", "UserSortField").with("default", "createdAt"))
});

pub static SHARED393: LazyLock<Schema> = LazyLock::new(|| enumeration(["createdAt", "email"]));

pub static SHARED394: LazyLock<Schema> =
    LazyLock::new(|| SORT_ORDER.optional().meta(JsObject::new().with("default", "desc")));

pub static USER_LIST_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("items", SHARED395.clone()), ("nextCursor", SHARED396.clone())]).id("UserListResponseDto")
});

pub static SHARED395: LazyLock<Schema> = LazyLock::new(|| array(USER_DTO.clone()));

pub static SHARED396: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static USER_UPDATE_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("disabled", SHARED397.clone())]).id("UserUpdateRequestDto"));

pub static SHARED397: LazyLock<Schema> = LazyLock::new(|| boolean().optional());

pub static USER_UPDATE_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("user", USER_DTO.clone())]).id("UserUpdateResponseDto"));

pub static ANNOUNCEMENT_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED398.clone()),
        ("title", SHARED399.clone()),
        ("body", SHARED400.clone()),
        ("severity", ANNOUNCEMENT_SEVERITY.clone()),
        ("dismissable", SHARED401.clone()),
        ("link", SHARED402.clone()),
        ("expiresAt", ISO_DATETIME_TO_DATE.clone()),
    ])
    .id("AnnouncementDto")
});

pub static SHARED398: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED399: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED400: LazyLock<Schema> = LazyLock::new(|| string().describe("Plain text; may contain line breaks"));

pub static SHARED401: LazyLock<Schema> =
    LazyLock::new(|| boolean().describe("Clients remember dismissals locally, keyed by id"));

pub static SHARED402: LazyLock<Schema> = LazyLock::new(|| object([("label", string()), ("url", string())]).nullable());

pub static ANNOUNCEMENT_LIST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("items", SHARED403.clone())]).id("AnnouncementListDto"));

pub static SHARED403: LazyLock<Schema> =
    LazyLock::new(|| array(ANNOUNCEMENT_DTO.clone()).describe("Most severe first, then newest first"));

pub static ANNOUNCEMENT_LIST_QUERY_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("app", SHARED404.clone())]).id("AnnouncementListQueryDto"));

pub static SHARED404: LazyLock<Schema> =
    LazyLock::new(|| ANNOUNCEMENT_APP.describe("The app asking, matched against the targeted apps"));

pub static API_TOKEN_CREATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("name", SHARED405.clone()), ("scopes", SHARED406.clone()), ("expiresAt", SHARED407.clone())])
        .id("ApiTokenCreateRequestDto")
});

pub static SHARED405: LazyLock<Schema> = LazyLock::new(|| SHARED36.min(1.0).max(100.0));

pub static SHARED406: LazyLock<Schema> = LazyLock::new(|| array(API_TOKEN_SCOPE.clone()).min(1.0));

pub static API_TOKEN_SCOPE: LazyLock<Schema> = LazyLock::new(|| {
    enumeration([
        "account:read",
        "repositories:read",
        "repositories:write",
        "metrics:write",
        "connections:read",
        "connections:write",
        "notifications:read",
        "notifications:write",
        "billing:read",
    ])
    .id("ApiTokenScope")
});

pub static SHARED407: LazyLock<Schema> =
    LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable().describe("Null for a token that never expires"));

pub static API_TOKEN_CREATE_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("token", API_TOKEN_DTO.clone()), ("secret", SHARED415.clone())]).id("ApiTokenCreateResponseDto")
});

pub static API_TOKEN_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED408.clone()),
        ("name", SHARED409.clone()),
        ("prefix", SHARED410.clone()),
        ("scopes", SHARED411.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
        ("expiresAt", SHARED412.clone()),
        ("lastUsedAt", SHARED413.clone()),
        ("lastUsedIp", SHARED414.clone()),
    ])
    .id("ApiTokenDto")
});

pub static SHARED408: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED409: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED410: LazyLock<Schema> =
    LazyLock::new(|| string().describe("The first characters of the token, to tell tokens apart"));

pub static SHARED411: LazyLock<Schema> =
    LazyLock::new(|| array(API_TOKEN_SCOPE.clone()).describe("A write scope also grants the matching read scope"));

pub static SHARED412: LazyLock<Schema> =
    LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable().describe("Null when the token never expires"));

pub static SHARED413: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED414: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED415: LazyLock<Schema> =
    LazyLock::new(|| string().describe("Shown once; send it as \"Authorization: Bearer <secret>\""));

pub static API_TOKEN_LIST_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("tokens", SHARED416.clone())]).id("ApiTokenListResponseDto"));

pub static SHARED416: LazyLock<Schema> = LazyLock::new(|| array(API_TOKEN_DTO.clone()));

pub static API_TOKEN_ROTATE_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("expiresAt", SHARED407.clone())]).id("ApiTokenRotateRequestDto"));

pub static API_TOKEN_UPDATE_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("name", SHARED405.clone())]).id("ApiTokenUpdateRequestDto"));

pub static AUTH_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED417.clone()),
        ("name", SHARED418.clone()),
        ("email", SHARED419.clone()),
        ("sessionId", SHARED420.clone()),
        ("apiTokenId", SHARED422.clone()),
        ("scopes", SHARED424.clone()),
        ("connectionId", SHARED426.clone()),
        ("features", SHARED427.clone()),
    ])
    .id("AuthDto")
});

pub static SHARED417: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED418: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED419: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED420: LazyLock<Schema> =
    LazyLock::new(|| SHARED421.nullable().describe("Null when authenticated with an API token"));

pub static SHARED421: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED422: LazyLock<Schema> =
    LazyLock::new(|| SHARED423.nullable().describe("Null when authenticated with a session"));

pub static SHARED423: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED424: LazyLock<Schema> = LazyLock::new(|| {
    SHARED425.nullable().describe("What the API token may do; null for a session, which may do anything")
});

pub static SHARED425: LazyLock<Schema> = LazyLock::new(|| array(API_TOKEN_SCOPE.clone()));

pub static SHARED426: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED427: LazyLock<Schema> = LazyLock::new(|| record(string(), boolean()));

pub static DEVICE_FLOW_EVENT_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("type", DEVICE_FLOW_EVENT_TYPE.clone()),
        ("userCode", SHARED428.clone()),
        ("verificationUri", SHARED429.clone()),
        ("accessToken", SHARED430.clone()),
        ("userId", SHARED431.clone()),
        ("reason", SHARED432.clone()),
    ])
    .meta(JsObject::new().with("id", "DeviceFlowEventDto").with("deprecated", JsValue::from(true)))
});

pub static DEVICE_FLOW_EVENT_TYPE: LazyLock<Schema> = LazyLock::new(|| {
    enumeration(["START", "SUCCESS", "FAILURE"])
        .meta(JsObject::new().with("id", "DeviceFlowEventType").with("deprecated", JsValue::from(true)))
});

pub static SHARED428: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED429: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED430: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED431: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED432: LazyLock<Schema> = LazyLock::new(|| DEVICE_FLOW_FAILURE_REASON.optional());

pub static DEVICE_FLOW_FAILURE_REASON: LazyLock<Schema> = LazyLock::new(|| {
    enumeration(["UNKNOWN", "FEATURE_NOT_ENABLED", "EXPIRED", "ACCESS_DENIED", "UNSUPPORTED_CONNECTION_TYPE"])
        .id("DeviceFlowFailureReason")
});

pub static DEVICE_FLOW_IDENTITY_POLL_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("deviceCode", SHARED433.clone())]).id("DeviceFlowIdentityPollRequestDto"));

pub static SHARED433: LazyLock<Schema> = LazyLock::new(|| string().min(1.0).describe("Device verification code"));

pub static DEVICE_FLOW_POLL_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("status", DEVICE_FLOW_POLL_STATUS.clone()),
        ("accessToken", SHARED434.clone()),
        ("userId", SHARED436.clone()),
        ("reason", SHARED438.clone()),
    ])
    .id("DeviceFlowPollDto")
});

pub static DEVICE_FLOW_POLL_STATUS: LazyLock<Schema> = LazyLock::new(|| {
    enumeration(["PENDING", "SLOW_DOWN", "SUCCESS", "FAILURE"])
        .meta(JsObject::new().with("id", "DeviceFlowPollStatus").with("description", "Poll status"))
});

pub static SHARED434: LazyLock<Schema> = LazyLock::new(|| SHARED435.optional().describe("Device session token"));

pub static SHARED435: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED436: LazyLock<Schema> = LazyLock::new(|| SHARED437.optional().describe("Authenticated user ID"));

pub static SHARED437: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED438: LazyLock<Schema> =
    LazyLock::new(|| DEVICE_FLOW_FAILURE_REASON.optional().describe("Failure reason"));

pub static DEVICE_FLOW_POLL_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("deviceCode", SHARED433.clone()),
        ("connectionType", SHARED439.clone()),
        ("connectionName", SHARED441.clone()),
    ])
    .id("DeviceFlowPollRequestDto")
});

pub static SHARED439: LazyLock<Schema> =
    LazyLock::new(|| SHARED440.optional().describe("immich | standalone | restic | macos | windows | linux"));

pub static SHARED440: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED441: LazyLock<Schema> =
    LazyLock::new(|| SHARED442.optional().describe("Instance name, e.g. a hostname"));

pub static SHARED442: LazyLock<Schema> = LazyLock::new(|| SHARED36.max(255.0));

pub static DEVICE_FLOW_START_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("deviceCode", SHARED443.clone()),
        ("userCode", SHARED444.clone()),
        ("verificationUri", SHARED445.clone()),
        ("verificationUriComplete", SHARED446.clone()),
        ("expiresIn", SHARED448.clone()),
        ("interval", SHARED449.clone()),
    ])
    .id("DeviceFlowStartDto")
});

pub static SHARED443: LazyLock<Schema> = LazyLock::new(|| string().describe("Device verification code"));

pub static SHARED444: LazyLock<Schema> = LazyLock::new(|| string().describe("End-user verification code"));

pub static SHARED445: LazyLock<Schema> = LazyLock::new(|| string().describe("End-user verification URI"));

pub static SHARED446: LazyLock<Schema> =
    LazyLock::new(|| SHARED447.optional().describe("Verification URI including the user code"));

pub static SHARED447: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED448: LazyLock<Schema> =
    LazyLock::new(|| number().integer().describe("Seconds until the device code expires"));

pub static SHARED449: LazyLock<Schema> =
    LazyLock::new(|| SHARED450.optional().describe("Minimum seconds between polls"));

pub static SHARED450: LazyLock<Schema> = LazyLock::new(|| number().integer());

pub static BACKUP_NOTIFICATION_PREFERENCES_UPDATE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("onSuccess", SHARED451.clone()),
        ("onWarning", SHARED452.clone()),
        ("onFailure", SHARED453.clone()),
        ("frequency", SHARED454.clone()),
        ("onOverdue", SHARED455.clone()),
        ("overdueGraceHours", SHARED457.clone()),
    ])
    .id("BackupNotificationPreferencesUpdateDto")
});

pub static SHARED451: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED452: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED453: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED454: LazyLock<Schema> = LazyLock::new(|| {
    BACKUP_NOTIFICATION_FREQUENCY.describe(
        "`every`: email each matching result. `change`: only when a result \
differs from the previous one.",
    )
});

pub static BACKUP_NOTIFICATION_FREQUENCY: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["every", "change"]).id("BackupNotificationFrequency"));

pub static SHARED455: LazyLock<Schema> = LazyLock::new(|| SHARED456.optional());

pub static SHARED456: LazyLock<Schema> = LazyLock::new(|| {
    boolean().describe(
        "Email when no backup succeeds by the time the reported schedule \
expects one.",
    )
});

pub static SHARED457: LazyLock<Schema> = LazyLock::new(|| SHARED458.optional());

pub static SHARED458: LazyLock<Schema> = LazyLock::new(|| {
    int().min(1.0).max(336.0).describe(
        "How long after a scheduled run to wait for a successful backup \
before emailing.",
    )
});

pub static BACKUP_NOTIFICATION_SETTINGS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("email", SHARED459.clone()),
        ("emailEnabled", SHARED460.clone()),
        ("defaults", BACKUP_NOTIFICATION_PREFERENCES_DTO.clone()),
        ("connections", SHARED461.clone()),
    ])
    .id("BackupNotificationSettingsDto")
});

pub static SHARED459: LazyLock<Schema> = LazyLock::new(|| string().describe("Where notifications are sent."));

pub static SHARED460: LazyLock<Schema> =
    LazyLock::new(|| boolean().describe("Email delivery is configured on this deployment."));

pub static BACKUP_NOTIFICATION_PREFERENCES_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("onSuccess", SHARED451.clone()),
        ("onWarning", SHARED452.clone()),
        ("onFailure", SHARED453.clone()),
        ("frequency", SHARED454.clone()),
        ("onOverdue", SHARED456.clone()),
        ("overdueGraceHours", SHARED458.clone()),
    ])
    .id("BackupNotificationPreferencesDto")
});

pub static SHARED461: LazyLock<Schema> = LazyLock::new(|| array(CONNECTION_BACKUP_NOTIFICATIONS_DTO.clone()));

pub static CONNECTION_BACKUP_NOTIFICATIONS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("connectionId", SHARED462.clone()),
        ("connectionName", SHARED463.clone()),
        ("connectionType", SHARED464.clone()),
        ("override", SHARED465.clone()),
        ("reportsSchedule", SHARED466.clone()),
    ])
    .id("ConnectionBackupNotificationsDto")
});

pub static SHARED462: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED463: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED464: LazyLock<Schema> = LazyLock::new(|| {
    string().meta(
        JsObject::new().with(
            "enum",
            JsValue::Array(
                vec![
                    JsValue::from("immich"),
                    JsValue::from("standalone"),
                    JsValue::from("restic"),
                    JsValue::from("macos"),
                    JsValue::from("windows"),
                    JsValue::from("linux"),
                ]
                .into(),
            ),
        ),
    )
});

pub static SHARED465: LazyLock<Schema> = LazyLock::new(|| {
    BACKUP_NOTIFICATION_PREFERENCES_DTO.nullable().describe("Null when the connection uses the defaults.")
});

pub static SHARED466: LazyLock<Schema> = LazyLock::new(|| {
    boolean().describe(
        "A repository of this connection reported its backup schedule, \
so missed backups are detected.",
    )
});

pub static CONNECTION_ADOPT_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("repositoryIds", SHARED467.clone())]).id("ConnectionAdoptRequestDto"));

pub static SHARED467: LazyLock<Schema> = LazyLock::new(|| {
    array(SHARED468.clone()).min(1.0).describe(
        "Repositories to move to this one, from the default connection \
or a connection of the same type",
    )
});

pub static SHARED468: LazyLock<Schema> = LazyLock::new(uuid);

pub static CONNECTION_CREATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("type", SHARED469.clone()), ("name", SHARED470.clone())]).id("ConnectionCreateRequestDto")
});

pub static SHARED469: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["immich", "standalone", "restic", "macos", "windows", "linux"]));

pub static SHARED470: LazyLock<Schema> = LazyLock::new(|| SHARED36.min(1.0).max(120.0));

pub static CONNECTION_DELETE_QUERY_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("force", SHARED471.clone())]).id("ConnectionDeleteQueryDto"));

pub static SHARED471: LazyLock<Schema> = LazyLock::new(|| {
    SHARED472.optional().meta(JsObject::new().with("type", "boolean")).describe(
        "Sign out every device bound to this connection instead of refusing \
with 409",
    )
});

pub static SHARED472: LazyLock<Schema> = LazyLock::new(stringbool);

pub static CONNECTION_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED473.clone()),
        ("type", SHARED474.clone()),
        ("name", SHARED475.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
        ("lastSeenAt", SHARED476.clone()),
        ("repositoryCount", SHARED477.clone()),
        ("sessionCount", SHARED478.clone()),
        ("sizeBytes", SHARED479.clone()),
        ("objectCount", SHARED480.clone()),
        ("billableBytes", SHARED481.clone()),
    ])
    .id("ConnectionDto")
});

pub static SHARED473: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED474: LazyLock<Schema> = LazyLock::new(|| {
    string().meta(
        JsObject::new().with(
            "enum",
            JsValue::Array(
                vec![
                    JsValue::from("immich"),
                    JsValue::from("standalone"),
                    JsValue::from("restic"),
                    JsValue::from("macos"),
                    JsValue::from("windows"),
                    JsValue::from("linux"),
                ]
                .into(),
            ),
        ),
    )
});

pub static SHARED475: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED476: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED477: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED478: LazyLock<Schema> = LazyLock::new(|| {
    number().describe(
        "Devices signed in to this connection; deleting it while any are \
requires `force`, which signs them out.",
    )
});

pub static SHARED479: LazyLock<Schema> = LazyLock::new(|| {
    number().describe(
        "Rolled-up storage across this connection’s repositories (RGW \
size).",
    )
});

pub static SHARED480: LazyLock<Schema> =
    LazyLock::new(|| number().describe("Rolled-up object count across this connection’s repositories."));

pub static SHARED481: LazyLock<Schema> =
    LazyLock::new(|| number().describe("Billed bytes: per-object min-size floor applied (immich exempt)."));

pub static CONNECTION_LIST_RESPONSE_DTO_VARIANT: LazyLock<Schema> =
    LazyLock::new(|| object([("connections", SHARED482.clone())]).id("ConnectionListResponseDto"));

pub static SHARED482: LazyLock<Schema> = LazyLock::new(|| array(CONNECTION_DTO.clone()));

pub static CONNECTION_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("connection", CONNECTION_DTO.clone())]).id("ConnectionResponseDto"));

pub static CONNECTION_UPDATE_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("name", SHARED470.clone())]).id("ConnectionUpdateRequestDto"));

pub static DISCORD_INVITE_BATCH_CREATE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("guildId", SHARED483.clone()),
        ("channelId", SHARED484.clone()),
        ("maxClaims", SHARED485.clone()),
        ("createdByDiscordUserId", SHARED486.clone()),
    ])
    .id("DiscordInviteBatchCreateDto")
});

pub static SHARED483: LazyLock<Schema> = LazyLock::new(|| string().max(64.0));

pub static SHARED484: LazyLock<Schema> = LazyLock::new(|| string().max(64.0));

pub static SHARED485: LazyLock<Schema> = LazyLock::new(|| int().min(1.0).max(500.0));

pub static SHARED486: LazyLock<Schema> = LazyLock::new(|| string().max(64.0));

pub static DISCORD_INVITE_BATCH_DTO_VARIANT: LazyLock<Schema> = LazyLock::new(|| {
    object([("id", SHARED487.clone()), ("maxClaims", SHARED488.clone()), ("claimed", SHARED489.clone())])
        .id("DiscordInviteBatchDto")
});

pub static SHARED487: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED488: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED489: LazyLock<Schema> = LazyLock::new(number);

pub static DISCORD_INVITE_BATCH_LIST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("items", SHARED490.clone())]).id("DiscordInviteBatchListDto"));

pub static SHARED490: LazyLock<Schema> = LazyLock::new(|| array(DISCORD_INVITE_BATCH_STATUS_DTO.clone()));

pub static DISCORD_INVITE_BATCH_STATUS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED491.clone()),
        ("guildId", SHARED492.clone()),
        ("channelId", SHARED493.clone()),
        ("messageId", SHARED494.clone()),
        ("maxClaims", SHARED495.clone()),
        ("remaining", SHARED496.clone()),
        ("cancelledAt", SHARED497.clone()),
        ("createdByDiscordUserId", SHARED498.clone()),
    ])
    .id("DiscordInviteBatchStatusDto")
});

pub static SHARED491: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED492: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED493: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED494: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED495: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED496: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED497: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED498: LazyLock<Schema> = LazyLock::new(string);

pub static DISCORD_INVITE_BATCH_MESSAGE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("messageId", SHARED499.clone())]).id("DiscordInviteBatchMessageDto"));

pub static SHARED499: LazyLock<Schema> = LazyLock::new(|| string().max(64.0));

pub static DISCORD_INVITE_CREATE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("discordUserId", SHARED500.clone()),
        ("discordUsername", SHARED501.clone()),
        ("batchId", SHARED502.clone()),
    ])
    .id("DiscordInviteCreateDto")
});

pub static SHARED500: LazyLock<Schema> = LazyLock::new(|| string().max(64.0));

pub static SHARED501: LazyLock<Schema> = LazyLock::new(|| string().max(120.0));

pub static SHARED502: LazyLock<Schema> = LazyLock::new(|| uuid().optional());

pub static DISCORD_INVITE_CREATED_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("code", SHARED503.clone()), ("expiresAt", ISO_DATETIME_TO_DATE.clone()), ("remaining", SHARED504.clone())])
        .id("DiscordInviteCreatedDto")
});

pub static SHARED503: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED504: LazyLock<Schema> = LazyLock::new(|| number().nullable());

pub static DISCORD_INVITE_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("discordUsername", SHARED505.clone())]).id("DiscordInviteResponseDto"));

pub static SHARED505: LazyLock<Schema> = LazyLock::new(string);

pub static DISCORD_LINK_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("userId", SHARED506.clone()),
        ("discordUserId", SHARED507.clone()),
        ("discordUsername", SHARED508.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
    ])
    .id("DiscordLinkDto")
});

pub static SHARED506: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED507: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED508: LazyLock<Schema> = LazyLock::new(string);

pub static DISCORD_LINK_REQUEST_CREATE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("discordUserId", SHARED509.clone()), ("discordUsername", SHARED510.clone())])
        .id("DiscordLinkRequestCreateDto")
});

pub static SHARED509: LazyLock<Schema> = LazyLock::new(|| string().max(64.0));

pub static SHARED510: LazyLock<Schema> = LazyLock::new(|| string().max(120.0));

pub static DISCORD_LINK_REQUEST_CREATED_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("code", SHARED511.clone()), ("expiresAt", ISO_DATETIME_TO_DATE.clone())])
        .id("DiscordLinkRequestCreatedDto")
});

pub static SHARED511: LazyLock<Schema> = LazyLock::new(string);

pub static DISCORD_LINK_REQUEST_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("discordUsername", SHARED512.clone())]).id("DiscordLinkRequestResponseDto"));

pub static SHARED512: LazyLock<Schema> = LazyLock::new(string);

pub static DISCORD_LINK_USERNAME_UPDATE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("discordUsername", SHARED513.clone())]).id("DiscordLinkUsernameUpdateDto"));

pub static SHARED513: LazyLock<Schema> = LazyLock::new(|| string().max(120.0));

pub static DISCORD_PENDING_TESTERS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("grants", SHARED514.clone()), ("welcomes", SHARED516.clone())]).id("DiscordPendingTestersDto")
});

pub static SHARED514: LazyLock<Schema> =
    LazyLock::new(|| array(SHARED515.clone()).describe("Linked testers who still need the role"));

pub static SHARED515: LazyLock<Schema> = LazyLock::new(|| object([("discordUserId", string())]));

pub static SHARED516: LazyLock<Schema> =
    LazyLock::new(|| array(SHARED517.clone()).describe("Testers the bot gave the role to but has not welcomed yet"));

pub static SHARED517: LazyLock<Schema> = LazyLock::new(|| object([("discordUserId", string())]));

pub static DISCORD_SUPPORT_MODE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("status", SHARED518.clone())]).id("DiscordSupportModeDto"));

pub static SHARED518: LazyLock<Schema> = LazyLock::new(|| enumeration(["enabled", "already-enabled"]));

pub static DISCORD_SUPPORT_MODE_ENABLE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("discordUserId", SHARED519.clone())]).id("DiscordSupportModeEnableDto"));

pub static SHARED519: LazyLock<Schema> = LazyLock::new(|| string().max(64.0));

pub static DISCORD_SUPPORT_MODE_TICKET_LIST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("items", SHARED520.clone())]).id("DiscordSupportModeTicketListDto"));

pub static SHARED520: LazyLock<Schema> = LazyLock::new(|| array(object([("threadId", string())])));

pub static DISCORD_TESTER_GRANT_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("needsWelcome", SHARED521.clone())]).id("DiscordTesterGrantDto"));

pub static SHARED521: LazyLock<Schema> =
    LazyLock::new(|| boolean().describe("False when the member already had the role"));

pub static DISCORD_TICKET_CREATE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("threadId", SHARED522.clone()),
        ("staffThreadId", SHARED523.clone()),
        ("freshdeskTicketId", SHARED524.clone()),
        ("discordUserId", SHARED525.clone()),
        ("userId", SHARED526.clone()),
        ("lastMirroredMessageId", SHARED527.clone()),
        ("lastStaffMirroredMessageId", SHARED528.clone()),
    ])
    .id("DiscordTicketCreateDto")
});

pub static SHARED522: LazyLock<Schema> = LazyLock::new(|| string().max(64.0));

pub static SHARED523: LazyLock<Schema> = LazyLock::new(|| string().max(64.0).optional());

pub static SHARED524: LazyLock<Schema> = LazyLock::new(|| string().max(64.0));

pub static SHARED525: LazyLock<Schema> = LazyLock::new(|| string().max(64.0));

pub static SHARED526: LazyLock<Schema> = LazyLock::new(|| uuid().optional());

pub static SHARED527: LazyLock<Schema> = LazyLock::new(|| string().max(64.0).optional());

pub static SHARED528: LazyLock<Schema> = LazyLock::new(|| string().max(64.0).optional());

pub static DISCORD_TICKET_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED529.clone()),
        ("threadId", SHARED530.clone()),
        ("staffThreadId", SHARED531.clone()),
        ("freshdeskTicketId", SHARED532.clone()),
        ("discordUserId", SHARED533.clone()),
        ("userId", SHARED534.clone()),
        ("emailSubscribed", SHARED535.clone()),
        ("lastMirroredMessageId", SHARED536.clone()),
        ("lastStaffMirroredMessageId", SHARED537.clone()),
        ("lastFreshdeskConversationId", SHARED538.clone()),
        ("closedAt", SHARED539.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
    ])
    .id("DiscordTicketDto")
});

pub static SHARED529: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED530: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED531: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED532: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED533: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED534: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED535: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED536: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED537: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED538: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED539: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static DISCORD_TICKET_LIST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("items", SHARED540.clone())]).id("DiscordTicketListDto"));

pub static SHARED540: LazyLock<Schema> = LazyLock::new(|| array(DISCORD_TICKET_DTO.clone()));

pub static DISCORD_TICKET_UPDATE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("emailSubscribed", SHARED541.clone()),
        ("lastMirroredMessageId", SHARED542.clone()),
        ("lastStaffMirroredMessageId", SHARED543.clone()),
        ("lastFreshdeskConversationId", SHARED544.clone()),
        ("closed", SHARED545.clone()),
    ])
    .id("DiscordTicketUpdateDto")
});

pub static SHARED541: LazyLock<Schema> = LazyLock::new(|| boolean().optional());

pub static SHARED542: LazyLock<Schema> = LazyLock::new(|| string().max(64.0).optional());

pub static SHARED543: LazyLock<Schema> = LazyLock::new(|| string().max(64.0).optional());

pub static SHARED544: LazyLock<Schema> = LazyLock::new(|| string().max(64.0).optional());

pub static SHARED545: LazyLock<Schema> = LazyLock::new(|| boolean().optional());

pub static DISCORD_USER_SUMMARY_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED546.clone()),
        ("name", SHARED547.clone()),
        ("email", SHARED548.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
        ("connectionCount", SHARED549.clone()),
        ("repositoryCount", SHARED550.clone()),
        ("lastSeenAt", SHARED551.clone()),
    ])
    .id("DiscordUserSummaryDto")
});

pub static SHARED546: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED547: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED548: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED549: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED550: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED551: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static EMAIL_SUBSCRIPTION_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("email", SHARED552.clone()), ("subscribed", SHARED553.clone()), ("bounced", SHARED554.clone())])
        .id("EmailSubscriptionDto")
});

pub static SHARED552: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED553: LazyLock<Schema> =
    LazyLock::new(|| boolean().describe("Whether marketing email reaches this address"));

pub static SHARED554: LazyLock<Schema> =
    LazyLock::new(|| boolean().describe("Email to this address bounced, so nothing is sent to it"));

pub static EMAIL_TOKEN_QUERY_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("token", SHARED555.clone())]).id("EmailTokenQueryDto"));

pub static SHARED555: LazyLock<Schema> = LazyLock::new(|| string().min(1.0).max(1024.0));

pub static FAMILY_INVITE_CREATE_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("email", SHARED556.clone())]).id("FamilyInviteCreateRequestDto"));

pub static SHARED556: LazyLock<Schema> = LazyLock::new(|| email().max(320.0));

pub static FAMILY_INVITE_CREATE_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("invite", FAMILY_INVITE_DTO.clone()), ("inviteUrl", SHARED560.clone())])
        .id("FamilyInviteCreateResponseDto")
});

pub static FAMILY_INVITE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED557.clone()),
        ("email", SHARED558.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
        ("expiresAt", ISO_DATETIME_TO_DATE.clone()),
        ("emailSent", SHARED559.clone()),
    ])
    .id("FamilyInviteDto")
});

pub static SHARED557: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED558: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED559: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED560: LazyLock<Schema> = LazyLock::new(|| {
    string().describe(
        "Single-use link to share; also emailed when email delivery is \
configured.",
    )
});

pub static FAMILY_INVITE_PREVIEW_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("ownerName", SHARED561.clone()), ("expiresAt", ISO_DATETIME_TO_DATE.clone())]).id("FamilyInvitePreviewDto")
});

pub static SHARED561: LazyLock<Schema> = LazyLock::new(string);

pub static FAMILY_JOIN_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("token", SHARED562.clone())]).id("FamilyJoinRequestDto"));

pub static SHARED562: LazyLock<Schema> = LazyLock::new(|| string().min(1.0).max(128.0));

pub static FAMILY_MEMBER_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("userId", SHARED563.clone()),
        ("name", SHARED564.clone()),
        ("email", SHARED565.clone()),
        ("joinedAt", ISO_DATETIME_TO_DATE.clone()),
        ("isOwner", SHARED566.clone()),
        ("billableBytes", SHARED567.clone()),
    ])
    .id("FamilyMemberDto")
});

pub static SHARED563: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED564: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED565: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED566: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED567: LazyLock<Schema> = LazyLock::new(|| {
    SHARED568.nullable().describe(
        "Billed bytes across the member’s connections; only the owner \
and the member themselves see it.",
    )
});

pub static SHARED568: LazyLock<Schema> = LazyLock::new(number);

pub static FAMILY_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED569.clone()),
        ("isOwner", SHARED570.clone()),
        ("canInvite", SHARED571.clone()),
        ("members", SHARED572.clone()),
        ("invites", SHARED573.clone()),
        ("totalBillableBytes", SHARED574.clone()),
    ])
    .id("FamilyResponseDto")
});

pub static SHARED569: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED570: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED571: LazyLock<Schema> =
    LazyLock::new(|| boolean().describe("The caller owns this family and has the families feature."));

pub static SHARED572: LazyLock<Schema> = LazyLock::new(|| array(FAMILY_MEMBER_DTO.clone()));

pub static SHARED573: LazyLock<Schema> = LazyLock::new(|| {
    array(FAMILY_INVITE_DTO.clone()).describe("Pending invites; empty unless the caller is the owner.")
});

pub static SHARED574: LazyLock<Schema> =
    LazyLock::new(|| SHARED575.nullable().describe("Billed bytes across every member; owner only."));

pub static SHARED575: LazyLock<Schema> = LazyLock::new(number);

pub static META_CLUSTER_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("code", SHARED576.clone()), ("display_name", SHARED577.clone()), ("cluster_config", SHARED578.clone())])
        .id("MetaClusterDto")
});

pub static SHARED576: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED577: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED578: LazyLock<Schema> =
    LazyLock::new(|| META_CONFIG_OVERRIDES_DTO.describe("Per-cluster overrides of the global and site config"));

pub static META_CONFIG_OVERRIDES_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("restic_pack_size_mib", SHARED579.clone()), ("connections_math", SHARED580.clone())])
        .id("MetaConfigOverridesDto")
});

pub static SHARED579: LazyLock<Schema> = LazyLock::new(|| number().optional());

pub static SHARED580: LazyLock<Schema> = LazyLock::new(|| {
    SHARED581.optional().describe(
        "Client-evaluated expression: integers, cores, min, max, + - * \
/",
    )
});

pub static SHARED581: LazyLock<Schema> = LazyLock::new(string);

pub static META_CONFIG_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("restic_pack_size_mib", SHARED582.clone()), ("connections_math", SHARED583.clone())]).id("MetaConfigDto")
});

pub static SHARED582: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED583: LazyLock<Schema> = LazyLock::new(|| {
    string().describe(
        "Client-evaluated expression: integers, cores, min, max, + - * \
/",
    )
});

pub static META_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("api_root", SHARED584.clone()),
        ("config", META_CONFIG_DTO.clone()),
        ("default_site", SHARED585.clone()),
        ("sites", SHARED586.clone()),
    ])
    .id("MetaResponseDto")
});

pub static SHARED584: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED585: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED586: LazyLock<Schema> = LazyLock::new(|| array(META_SITE_DTO.clone()));

pub static META_SITE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("code", SHARED587.clone()),
        ("display_name", SHARED588.clone()),
        ("description", SHARED589.clone()),
        ("rest_url", SHARED590.clone()),
        ("default_cluster", SHARED591.clone()),
        ("site_config", SHARED592.clone()),
        ("clusters", SHARED593.clone()),
    ])
    .id("MetaSiteDto")
});

pub static SHARED587: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED588: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED589: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED590: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED591: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED592: LazyLock<Schema> =
    LazyLock::new(|| META_CONFIG_OVERRIDES_DTO.describe("Per-site overrides of the global config"));

pub static SHARED593: LazyLock<Schema> = LazyLock::new(|| array(META_CLUSTER_DTO.clone()));

pub static REPOSITORY_METRICS_HISTORY_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED594.clone()),
        ("repositoryId", SHARED595.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
        ("sizeBytes", SHARED596.clone()),
        ("started", SHARED597.clone()),
        ("backup", SHARED598.clone()),
        ("backupStatus", SHARED599.clone()),
        ("backupDuration", SHARED600.clone()),
    ])
    .id("RepositoryMetricsHistoryDto")
});

pub static SHARED594: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED595: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED596: LazyLock<Schema> = LazyLock::new(|| number().nullable().optional());

pub static SHARED597: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable().optional());

pub static SHARED598: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable().optional());

pub static SHARED599: LazyLock<Schema> = LazyLock::new(|| BACKUP_STATUS_VARIANT.nullable().optional());

pub static BACKUP_STATUS_VARIANT: LazyLock<Schema> = LazyLock::new(|| {
    enumeration(["incomplete", "complete", "warn", "failed", "cancelled", "skipped"]).id("BackupStatus")
});

pub static SHARED600: LazyLock<Schema> = LazyLock::new(|| number().nullable().optional());

pub static REPOSITORY_METRICS_HISTORY_LIST_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("items", SHARED601.clone()), ("nextCursor", SHARED602.clone())])
        .id("RepositoryMetricsHistoryListResponseDto")
});

pub static SHARED601: LazyLock<Schema> = LazyLock::new(|| array(REPOSITORY_METRICS_HISTORY_DTO.clone()));

pub static SHARED602: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SUBMIT_BACKUP_END_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| SHARED603.transform(closures::resolve_outcome).id("SubmitBackupEndRequestDto"));

pub static SHARED603: LazyLock<Schema> = LazyLock::new(|| {
    object([("status", SHARED604.clone()), ("success", SHARED605.clone()), ("durationMs", SHARED606.clone())])
        .refine(closures::has_outcome)
        .error("Either status or success is required")
        .error_path(["status"])
});

pub static SHARED604: LazyLock<Schema> = LazyLock::new(|| BACKUP_STATUS_VARIANT.optional());

pub static SHARED605: LazyLock<Schema> = LazyLock::new(|| boolean().optional());

pub static SHARED606: LazyLock<Schema> = LazyLock::new(|| int().min(0.0));

pub static SUBMIT_STRUCTURED_LOG_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("summary", SHARED607.clone()), ("data", SHARED608.clone())]).id("SubmitStructuredLogRequestDto")
});

pub static SHARED607: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED608: LazyLock<Schema> = LazyLock::new(|| record(string(), unknown()));

pub static SUBMIT_UPDATE_SIZE_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("sizeBytes", SHARED609.clone())]).id("SubmitUpdateSizeRequestDto"));

pub static SHARED609: LazyLock<Schema> = LazyLock::new(|| int().min(0.0));

pub static CURSOR_PAGINATION_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("cursor", SHARED610.clone()), ("limit", SHARED611.clone())]).id("CursorPaginationDto"));

pub static SHARED610: LazyLock<Schema> = LazyLock::new(|| iso_datetime_offset().optional());

pub static SHARED611: LazyLock<Schema> =
    LazyLock::new(|| SHARED612.optional().meta(JsObject::new().with("default", JsValue::from(50.0))));

pub static SHARED612: LazyLock<Schema> = LazyLock::new(|| string().regex(r#"^\d+$"#, ""));

pub static REPOSITORY_CREATE_REQUEST_DTO_VARIANT: LazyLock<Schema> = LazyLock::new(|| {
    object([("name", SHARED613.clone()), ("worm", SHARED614.clone()), ("site", SHARED615.clone())])
        .id("RepositoryCreateRequestDto")
});

pub static SHARED613: LazyLock<Schema> = LazyLock::new(|| SHARED36.max(255.0));

pub static SHARED614: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED615: LazyLock<Schema> =
    LazyLock::new(|| SHARED616.optional().describe("Internal site code from /meta; defaults to default_site"));

pub static SHARED616: LazyLock<Schema> = LazyLock::new(string);

pub static REPOSITORY_CREATE_RESPONSE_DTO_VARIANT: LazyLock<Schema> =
    LazyLock::new(|| object([("repository", REPOSITORY_WITH_METRICS_DTO.clone())]).id("RepositoryCreateResponseDto"));

pub static REPOSITORY_WITH_METRICS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED617.clone()),
        ("worm", SHARED618.clone()),
        ("name", SHARED619.clone()),
        ("siteCode", SHARED620.clone()),
        ("storageClusterCode", SHARED622.clone()),
        ("connectionId", SHARED624.clone()),
        ("connectionType", SHARED625.clone()),
        ("metrics", REPOSITORY_METRICS_DTO_VARIANT.clone()),
        ("meter", SHARED631.clone()),
        ("schedule", SHARED635.clone()),
    ])
    .id("RepositoryWithMetricsDto")
});

pub static SHARED617: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED618: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED619: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED620: LazyLock<Schema> =
    LazyLock::new(|| SHARED621.nullable().describe("Stable internal site code the repository lives in"));

pub static SHARED621: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED622: LazyLock<Schema> =
    LazyLock::new(|| SHARED623.nullable().describe("Stable, globally unique internal storage cluster code"));

pub static SHARED623: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED624: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED625: LazyLock<Schema> = LazyLock::new(string);

pub static REPOSITORY_METRICS_DTO_VARIANT: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("sizeBytes", SHARED626.clone()),
        ("lastStarted", SHARED627.clone()),
        ("lastBackup", SHARED628.clone()),
        ("lastBackupStatus", SHARED629.clone()),
        ("lastBackupDuration", SHARED630.clone()),
    ])
    .id("RepositoryMetricsDto")
});

pub static SHARED626: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED627: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable().optional());

pub static SHARED628: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable().optional());

pub static SHARED629: LazyLock<Schema> = LazyLock::new(|| REPOSITORY_BACKUP_STATUS.nullable().optional());

pub static REPOSITORY_BACKUP_STATUS: LazyLock<Schema> = LazyLock::new(|| {
    enumeration(["incomplete", "complete", "warn", "failed", "cancelled"]).id("RepositoryBackupStatus")
});

pub static SHARED630: LazyLock<Schema> = LazyLock::new(|| number().nullable().optional());

pub static SHARED631: LazyLock<Schema> = LazyLock::new(|| REPOSITORY_METER_DTO.optional());

pub static REPOSITORY_METER_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("sizeBytes", SHARED632.clone()), ("objectCount", SHARED633.clone()), ("lastUpdated", SHARED634.clone())])
        .id("RepositoryMeterDto")
});

pub static SHARED632: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED633: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED634: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED635: LazyLock<Schema> = LazyLock::new(|| {
    REPOSITORY_SCHEDULE_STATUS_DTO.nullable().describe("Null until the client reports its backup schedule.")
});

pub static REPOSITORY_SCHEDULE_STATUS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("paused", SHARED636.clone()), ("overdueSince", SHARED637.clone())]).id("RepositoryScheduleStatusDto")
});

pub static SHARED636: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED637: LazyLock<Schema> = LazyLock::new(|| {
    ISO_DATETIME_TO_DATE.nullable().describe(
        "When a successful backup was due by, while none has finished \
since.",
    )
});

pub static REPOSITORY_CREATE_RESTIC_URL_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("url", SHARED638.clone())]).id("RepositoryCreateResticUrlDto"));

pub static SHARED638: LazyLock<Schema> = LazyLock::new(string);

pub static REPOSITORY_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED617.clone()),
        ("worm", SHARED618.clone()),
        ("name", SHARED619.clone()),
        ("siteCode", SHARED620.clone()),
        ("storageClusterCode", SHARED622.clone()),
        ("connectionId", SHARED624.clone()),
        ("connectionType", SHARED625.clone()),
    ])
    .id("RepositoryDto")
});

pub static REPOSITORY_GET_RESPONSE_DTO_VARIANT: LazyLock<Schema> =
    LazyLock::new(|| object([("repository", REPOSITORY_WITH_METRICS_DTO.clone())]).id("RepositoryGetResponseDto"));

pub static REPOSITORY_LIST_RESPONSE_DTO_VARIANT: LazyLock<Schema> =
    LazyLock::new(|| object([("repositories", SHARED639.clone())]).id("RepositoryListResponseDto"));

pub static SHARED639: LazyLock<Schema> = LazyLock::new(|| array(REPOSITORY_WITH_METRICS_DTO.clone()));

pub static REPOSITORY_UPDATE_REQUEST_DTO_VARIANT: LazyLock<Schema> = LazyLock::new(|| {
    object([("name", SHARED640.clone()), ("worm", SHARED641.clone())]).id("RepositoryUpdateRequestDto")
});

pub static SHARED640: LazyLock<Schema> = LazyLock::new(|| SHARED613.optional());

pub static SHARED641: LazyLock<Schema> = LazyLock::new(|| boolean().optional());

pub static REPOSITORY_UPDATE_RESPONSE_DTO_VARIANT: LazyLock<Schema> =
    LazyLock::new(|| object([("repository", REPOSITORY_WITH_METRICS_DTO.clone())]).id("RepositoryUpdateResponseDto"));

pub static REPOSITORY_SCHEDULE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("schedules", SHARED642.clone()), ("paused", SHARED645.clone()), ("graceSeconds", SHARED646.clone())])
        .id("RepositoryScheduleRequestDto")
});

pub static SHARED642: LazyLock<Schema> =
    LazyLock::new(|| array(BACKUP_SCHEDULE_DTO.clone()).max(32.0).describe("Empty when backups only run manually."));

pub static BACKUP_SCHEDULE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("cron", SHARED643.clone()), ("timezone", SHARED644.clone())])
        .refine(closures::is_valid_schedule)
        .error("Invalid cron expression or time zone")
        .error_path(["cron"])
        .id("BackupScheduleDto")
});

pub static SHARED643: LazyLock<Schema> =
    LazyLock::new(|| string().max(255.0).describe("Cron expression, with an optional leading seconds field."));

pub static SHARED644: LazyLock<Schema> =
    LazyLock::new(|| string().max(64.0).describe("IANA time zone the cron expression is evaluated in."));

pub static SHARED645: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED646: LazyLock<Schema> = LazyLock::new(|| {
    SHARED647.default(JsValue::from(0.0)).describe(
        "How long the client may hold a scheduled run back, such as while \
waiting for power or Wi-Fi.",
    )
});

pub static SHARED647: LazyLock<Schema> = LazyLock::new(|| int().min(0.0).max(2592000.0));

pub static USER_SESSION_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED648.clone()),
        ("kind", SHARED649.clone()),
        ("current", SHARED650.clone()),
        ("createdAt", SHARED651.clone()),
        ("lastSeenAt", SHARED652.clone()),
        ("lastSeenIp", SHARED653.clone()),
        ("userAgent", SHARED654.clone()),
        ("connection", SHARED655.clone()),
    ])
    .id("UserSessionDto")
});

pub static SHARED648: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED649: LazyLock<Schema> =
    LazyLock::new(|| SESSION_KIND.nullable().describe("Null for sessions created before kinds were recorded"));

pub static SESSION_KIND: LazyLock<Schema> = LazyLock::new(|| enumeration(["web", "device"]).id("SessionKind"));

pub static SHARED650: LazyLock<Schema> =
    LazyLock::new(|| boolean().describe("Whether this is the session making the request"));

pub static SHARED651: LazyLock<Schema> =
    LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable().describe("Null for sessions created before this was recorded"));

pub static SHARED652: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED653: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED654: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED655: LazyLock<Schema> =
    LazyLock::new(|| SHARED656.nullable().describe("The connection a device session is bound to"));

pub static SHARED656: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", string()),
        ("name", string()),
        (
            "type",
            string().meta(
                JsObject::new().with(
                    "enum",
                    JsValue::Array(
                        vec![
                            JsValue::from("immich"),
                            JsValue::from("standalone"),
                            JsValue::from("restic"),
                            JsValue::from("macos"),
                            JsValue::from("windows"),
                            JsValue::from("linux"),
                        ]
                        .into(),
                    ),
                ),
            ),
        ),
    ])
});

pub static USER_SESSION_LIST_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("sessions", SHARED657.clone())]).id("UserSessionListResponseDto"));

pub static SHARED657: LazyLock<Schema> = LazyLock::new(|| array(USER_SESSION_DTO.clone()));

pub static USER_SESSION_REVOKE_OTHERS_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("revoked", SHARED658.clone())]).id("UserSessionRevokeOthersResponseDto"));

pub static SHARED658: LazyLock<Schema> = LazyLock::new(|| number().describe("Number of web sessions signed out"));

pub static SUPPORT_LOG_SESSION_CREATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("jobId", SHARED659.clone()),
        ("jobName", SHARED660.clone()),
        ("includesPaths", SHARED661.clone()),
        ("clientVersion", SHARED662.clone()),
    ])
    .id("SupportLogSessionCreateRequestDto")
});

pub static SHARED659: LazyLock<Schema> = LazyLock::new(|| string().min(1.0).max(64.0));

pub static SHARED660: LazyLock<Schema> = LazyLock::new(|| string().min(1.0).max(64.0));

pub static SHARED661: LazyLock<Schema> =
    LazyLock::new(|| boolean().describe("Whether the streamed lines carry file paths or redacted placeholders"));

pub static SHARED662: LazyLock<Schema> = LazyLock::new(|| string().max(64.0).optional());

pub static SUPPORT_LOG_SESSION_TOKEN_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED663.clone()),
        ("token", SHARED664.clone()),
        ("url", SHARED665.clone()),
        ("expiresAt", ISO_DATETIME_TO_DATE.clone()),
    ])
    .id("SupportLogSessionTokenDto")
});

pub static SHARED663: LazyLock<Schema> = LazyLock::new(uuid);

pub static SHARED664: LazyLock<Schema> =
    LazyLock::new(|| string().describe("Bearer token for the support-logs streamer, bound to this session"));

pub static SHARED665: LazyLock<Schema> = LazyLock::new(|| url().describe("Where to POST the session’s log batches"));

pub static TESTING_GROUP_INVITE_PREVIEW_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("name", SHARED666.clone()), ("description", SHARED667.clone())]).id("TestingGroupInvitePreviewDto")
});

pub static SHARED666: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED667: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static TESTING_GROUP_JOIN_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("token", SHARED668.clone())]).id("TestingGroupJoinRequestDto"));

pub static SHARED668: LazyLock<Schema> = LazyLock::new(|| string().min(1.0).max(128.0));

pub static TESTING_GROUP_JOIN_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("alreadyMember", SHARED669.clone())]).id("TestingGroupJoinResponseDto"));

pub static SHARED669: LazyLock<Schema> = LazyLock::new(|| {
    boolean().describe(
        "The link was not used up because the user was already in the \
group",
    )
});

pub static TICKET_CREATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("action", TICKET_ACTION.clone()),
        ("repositoryId", SHARED670.clone()),
        ("connectionId", SHARED672.clone()),
    ])
    .refine(closures::names_ticket_target)
    .error(
        "connection.delete takes connectionId; every other action takes \
repositoryId",
    )
    .id("TicketCreateRequestDto")
});

pub static TICKET_ACTION: LazyLock<Schema> = LazyLock::new(|| {
    enumeration(["repository.delete", "repository.disable-worm", "connection.delete"]).id("TicketAction")
});

pub static SHARED670: LazyLock<Schema> =
    LazyLock::new(|| SHARED671.optional().describe("Repository the ticket is bound to, for repository actions"));

pub static SHARED671: LazyLock<Schema> = LazyLock::new(uuid);

pub static SHARED672: LazyLock<Schema> =
    LazyLock::new(|| SHARED673.optional().describe("Connection the ticket is bound to, for connection actions"));

pub static SHARED673: LazyLock<Schema> = LazyLock::new(uuid);

pub static TICKET_CREATE_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("redirectTo", SHARED674.clone())]).id("TicketCreateResponseDto"));

pub static SHARED674: LazyLock<Schema> = LazyLock::new(|| string().describe("IdP URL the browser must be sent to"));

pub static TICKET_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED675.clone()),
        ("action", TICKET_ACTION.clone()),
        ("repositoryId", SHARED676.clone()),
        ("repositoryName", SHARED677.clone()),
        ("metrics", SHARED678.clone()),
        ("meter", SHARED679.clone()),
        ("connection", SHARED680.clone()),
    ])
    .id("TicketDto")
});

pub static SHARED675: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED676: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED677: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED678: LazyLock<Schema> = LazyLock::new(|| REPOSITORY_METRICS_DTO_VARIANT.nullable());

pub static SHARED679: LazyLock<Schema> = LazyLock::new(|| REPOSITORY_METER_DTO.optional());

pub static SHARED680: LazyLock<Schema> =
    LazyLock::new(|| TICKET_CONNECTION_DTO.nullable().describe("Set for connection actions"));

pub static TICKET_CONNECTION_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED681.clone()),
        ("name", SHARED682.clone()),
        ("repositoryCount", SHARED683.clone()),
        ("sizeBytes", SHARED684.clone()),
    ])
    .id("TicketConnectionDto")
});

pub static SHARED681: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED682: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED683: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED684: LazyLock<Schema> =
    LazyLock::new(|| number().describe("Rolled-up storage across the connection’s repositories (RGW size)."));

pub static AUTH_DTO_VARIANT: LazyLock<Schema> = LazyLock::new(|| {
    object([("sub", SHARED685.clone()), ("email", SHARED686.clone()), ("name", SHARED687.clone())]).id("AuthDto")
});

pub static SHARED685: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED686: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED687: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static CLI_TOKEN_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("code", SHARED688.clone()), ("codeVerifier", SHARED689.clone())]).id("CliTokenRequestDto")
});

pub static SHARED688: LazyLock<Schema> =
    LazyLock::new(|| string().min(1.0).describe("One-time code delivered to the loopback redirect"));

pub static SHARED689: LazyLock<Schema> = LazyLock::new(|| {
    string().min(1.0).describe(
        "Plaintext verifier whose S256 hash was sent as code_challenge \
on /auth/cli/login",
    )
});

pub static CLI_TOKEN_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("accessToken", SHARED690.clone()), ("expiresAt", SHARED691.clone()), ("sub", SHARED692.clone())])
        .id("CliTokenResponseDto")
});

pub static SHARED690: LazyLock<Schema> = LazyLock::new(|| string().describe("Session JWT for Authorization: Bearer"));

pub static SHARED691: LazyLock<Schema> = LazyLock::new(|| string().describe("Session expiry, ISO 8601"));

pub static SHARED692: LazyLock<Schema> = LazyLock::new(string);

pub static BILLING_CHECKOUT_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("url", SHARED693.clone()), ("payment", SHARED695.clone())]).id("BillingCheckoutDto"));

pub static SHARED693: LazyLock<Schema> =
    LazyLock::new(|| SHARED694.nullable().describe("Where to send the browser to pay on Stripe's page"));

pub static SHARED694: LazyLock<Schema> = LazyLock::new(url);

pub static SHARED695: LazyLock<Schema> = LazyLock::new(|| {
    SHARED696.nullable().describe(
        "What the card form on the billing page needs, for countries paid \
there",
    )
});

pub static SHARED696: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("publishableKey", SHARED697.clone()),
        ("customerSessionClientSecret", SHARED698.clone()),
        ("ipConfirmationUrl", SHARED699.clone()),
    ])
});

pub static SHARED697: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED698: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED699: LazyLock<Schema> = LazyLock::new(|| {
    SHARED700.nullable().describe(
        "POST this URL from client to confirm the client's IP for billing \
purposes",
    )
});

pub static SHARED700: LazyLock<Schema> = LazyLock::new(url);

pub static BILLING_CHECKOUT_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("country", SHARED701.clone())]).id("BillingCheckoutRequestDto"));

pub static SHARED701: LazyLock<Schema> = LazyLock::new(|| {
    SHARED702
        .transform(closures::current_region_code)
        .refine(closures::is_checkout_country)
        .error("Select the country of your billing address")
});

pub static SHARED702: LazyLock<Schema> =
    LazyLock::new(|| string().regex(r#"^[A-Za-z]{2}$"#, "").error("Enter a two-letter country code"));

pub static BILLING_COUNTRIES_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("countries", SHARED703.clone())]).id("BillingCountriesDto"));

pub static SHARED703: LazyLock<Schema> = LazyLock::new(|| {
    array(object([
        ("code", string().describe("ISO 3166-1 alpha-2 code checkout accepts")),
        ("supported", boolean().describe("Whether FUTO Backups can take payments from this country")),
        ("route", SHARED704.nullable().describe("Where this country pays, when it can")),
    ]))
});

pub static SHARED704: LazyLock<Schema> = LazyLock::new(|| enumeration(["provider_merchant", "self_managed"]));

pub static BILLING_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("enabled", SHARED705.clone()),
        ("required", SHARED706.clone()),
        ("startsAt", SHARED707.clone()),
        ("started", SHARED708.clone()),
        ("pricePerTerabyteMonth", SHARED709.clone()),
        ("currency", SHARED711.clone()),
        ("minimumCharge", SHARED713.clone()),
        ("minimumMegabyteMonths", SHARED715.clone()),
        ("minimumMegabyteMonthsCharge", SHARED716.clone()),
        ("gracePeriodDays", SHARED718.clone()),
        ("retentionDays", SHARED719.clone()),
        ("rejoinWaitDays", SHARED720.clone()),
        ("status", SHARED721.clone()),
        ("route", SHARED722.clone()),
        ("currentPeriodStart", SHARED723.clone()),
        ("currentPeriodEnd", SHARED724.clone()),
        ("cancelAt", SHARED725.clone()),
        ("inactiveReason", SHARED726.clone()),
        ("paymentFailedAt", SHARED727.clone()),
        ("estimate", SHARED728.clone()),
        ("statements", SHARED729.clone()),
        ("activeBackups", SHARED730.clone()),
        ("billableBytes", SHARED731.clone()),
        ("payer", SHARED732.clone()),
        ("coveredUntil", SHARED734.clone()),
        ("entitlement", SHARED735.clone()),
        ("storageAllowance", SHARED742.clone()),
        ("subscriptionEntitlement", SHARED743.clone()),
    ])
    .id("BillingDto")
});

pub static SHARED705: LazyLock<Schema> = LazyLock::new(|| boolean().describe("Whether this deployment takes payments"));

pub static SHARED706: LazyLock<Schema> =
    LazyLock::new(|| boolean().describe("Whether new backups need an active subscription"));

pub static SHARED707: LazyLock<Schema> =
    LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable().describe("When usage starts being charged, in UTC"));

pub static SHARED708: LazyLock<Schema> = LazyLock::new(|| boolean().describe("Whether usage is being charged"));

pub static SHARED709: LazyLock<Schema> = LazyLock::new(|| {
    SHARED710.nullable().describe(
        "Price per terabyte-month this account pays, in cents/minor unit. \
Read from the provider on every request.",
    )
});

pub static SHARED710: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED711: LazyLock<Schema> =
    LazyLock::new(|| SHARED712.nullable().describe("Currency of the price and the minimum charge"));

pub static SHARED712: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED713: LazyLock<Schema> =
    LazyLock::new(|| SHARED714.nullable().describe("Minimum required charge, in cents/minor unit."));

pub static SHARED714: LazyLock<Schema> = LazyLock::new(int);

pub static SHARED715: LazyLock<Schema> =
    LazyLock::new(|| int().describe("The least usage a period with any usage is charged for"));

pub static SHARED716: LazyLock<Schema> = LazyLock::new(|| {
    SHARED717.nullable().describe(
        "What the least usage costs, in cents/minor unit. Null charges \
it at the price.",
    )
});

pub static SHARED717: LazyLock<Schema> = LazyLock::new(int);

pub static SHARED718: LazyLock<Schema> =
    LazyLock::new(|| int().describe("How long backups continue after a failed payment"));

pub static SHARED719: LazyLock<Schema> =
    LazyLock::new(|| int().describe("How long data is kept after a subscription ends"));

pub static SHARED720: LazyLock<Schema> = LazyLock::new(|| {
    int().describe(
        "How long a user who leaves or is removed from a family waits \
before joining another",
    )
});

pub static SHARED721: LazyLock<Schema> = LazyLock::new(|| BILLING_STATUS.nullable());

pub static BILLING_STATUS: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["new", "active", "inactive"]).id("BillingStatus"));

pub static SHARED722: LazyLock<Schema> = LazyLock::new(|| BILLING_ROUTE.nullable());

pub static BILLING_ROUTE: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["provider_merchant", "self_managed"]).id("BillingRoute"));

pub static SHARED723: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED724: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED725: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED726: LazyLock<Schema> =
    LazyLock::new(|| BILLING_INACTIVE_REASON.nullable().describe("Why the subscription is inactive, when it is"));

pub static BILLING_INACTIVE_REASON: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["payment_failed", "cancelled"]).id("BillingInactiveReason"));

pub static SHARED727: LazyLock<Schema> =
    LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable().describe("When the current payment failure started"));

pub static SHARED728: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("megabyteMonths", int()),
        ("carriedOverMegabyteMonths", int().describe("Usage from earlier periods not charged yet")),
        ("amount", int().describe("In the minor unit of the currency, including carried-over usage")),
        ("currency", string()),
    ])
    .nullable()
});

pub static SHARED729: LazyLock<Schema> = LazyLock::new(|| {
    array(object([
        ("id", uuid()),
        ("status", string()),
        ("periodStart", ISO_DATETIME_TO_DATE.clone()),
        ("periodEnd", ISO_DATETIME_TO_DATE.clone()),
        ("megabyteMonths", int().describe("Usage in this period")),
        ("carriedOverMegabyteMonths", int().describe("Usage from earlier periods charged in this statement")),
        (
            "carriedForward",
            boolean().describe(
                "Whether this period was not charged and its usage carried to \
a later period",
            ),
        ),
        ("subtotal", int()),
        ("tax", int()),
        ("total", int()),
        ("currency", string()),
        ("documentUrl", url().nullable()),
    ]))
});

pub static SHARED730: LazyLock<Schema> = LazyLock::new(|| {
    int().describe(
        "Backups this user pays for, or must pay for to keep, including \
their family members'. 0 when someone else pays.",
    )
});

pub static SHARED731: LazyLock<Schema> = LazyLock::new(|| {
    int().describe(
        "Storage this user pays for now, in bytes, including their family \
members'. 0 when someone else pays.",
    )
});

pub static SHARED732: LazyLock<Schema> =
    LazyLock::new(|| SHARED733.nullable().describe("The family's owner, when someone else pays for this account"));

pub static SHARED733: LazyLock<Schema> = LazyLock::new(|| object([("name", string()), ("backupsAllowed", boolean())]));

pub static SHARED734: LazyLock<Schema> = LazyLock::new(|| {
    ISO_DATETIME_TO_DATE.nullable().describe("When the family this user left today stops paying for their backups")
});

pub static SHARED735: LazyLock<Schema> =
    LazyLock::new(|| SHARED736.nullable().describe("Free storage covering all current usage without a subscription."));

pub static SHARED736: LazyLock<Schema> = LazyLock::new(|| {
    object([("freeGigabytes", SHARED737.clone()), ("overQuota", SHARED739.clone()), ("endsAt", SHARED741.clone())])
});

pub static SHARED737: LazyLock<Schema> = LazyLock::new(|| {
    SHARED738.optional().describe("Free decimal GB shared by the family. Omitted for unlimited storage.")
});

pub static SHARED738: LazyLock<Schema> = LazyLock::new(|| int().gt(0.0));

pub static SHARED739: LazyLock<Schema> =
    LazyLock::new(|| SHARED740.optional().describe("Whether current billable storage exceeds the allowance."));

pub static SHARED740: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED741: LazyLock<Schema> = LazyLock::new(|| {
    ISO_DATETIME_TO_DATE.nullable().describe("When storage stops being free. Null when it never does.")
});

pub static SHARED742: LazyLock<Schema> = LazyLock::new(|| {
    SHARED736.optional().describe(
        "Limited storage available without a subscription, including when \
over quota.",
    )
});

pub static SHARED743: LazyLock<Schema> = LazyLock::new(|| {
    SHARED744.optional().describe(
        "Larger allowance available with a subscription. Replaces the \
subscription-free allowance.",
    )
});

pub static SHARED744: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("freeGigabytes", SHARED737.clone()),
        ("overQuota", SHARED739.clone()),
        ("endsAt", SHARED741.clone()),
        ("active", boolean().describe("Whether the payer has an active subscription.")),
        (
            "keepMinimum",
            SHARED745.optional().describe(
                "This allowance is additional to the base plan, whose minimum \
still applies.",
            ),
        ),
        (
            "minimumWaivedGigabytes",
            SHARED746.optional().describe("Storage covered by a separate grant that also waives the minimum."),
        ),
        ("minimumWaivedUntil", ISO_DATETIME_TO_DATE.optional().describe("When the separate base price waiver ends.")),
    ])
});

pub static SHARED745: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED746: LazyLock<Schema> = LazyLock::new(|| int().gt(0.0));

pub static BILLING_IP_CONFIRMATION_QUERY_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("token", SHARED747.clone())]).id("BillingIpConfirmationQueryDto"));

pub static SHARED747: LazyLock<Schema> = LazyLock::new(|| string().min(1.0));

pub static BILLING_PAYMENT_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("status", SHARED748.clone()), ("subscription", SHARED749.clone()), ("clientSecret", SHARED750.clone())])
        .id("BillingPaymentDto")
});

pub static SHARED748: LazyLock<Schema> = LazyLock::new(|| enumeration(["active", "requires_action"]));

pub static SHARED749: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED750: LazyLock<Schema> =
    LazyLock::new(|| SHARED751.nullable().describe("For the bank check the browser must show, when one is needed"));

pub static SHARED751: LazyLock<Schema> = LazyLock::new(string);

pub static BILLING_PAYMENT_FINISH_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("subscription", SHARED752.clone())]).id("BillingPaymentFinishRequestDto"));

pub static SHARED752: LazyLock<Schema> =
    LazyLock::new(|| string().min(1.0).describe("The subscription whose bank check just finished"));

pub static BILLING_PAYMENT_METHOD_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("url", SHARED753.clone()), ("form", SHARED755.clone())]).id("BillingPaymentMethodDto"));

pub static SHARED753: LazyLock<Schema> =
    LazyLock::new(|| SHARED754.nullable().describe("Where to send the browser to change the card on Stripe's page"));

pub static SHARED754: LazyLock<Schema> = LazyLock::new(url);

pub static SHARED755: LazyLock<Schema> = LazyLock::new(|| {
    SHARED756.nullable().describe(
        "What the card form on the billing page needs, for subscriptions \
paid there",
    )
});

pub static SHARED756: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("publishableKey", SHARED697.clone()),
        ("customerSessionClientSecret", SHARED698.clone()),
        ("ipConfirmationUrl", SHARED699.clone()),
        ("country", string()),
    ])
});

pub static BILLING_PAYMENT_METHOD_FINISH_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("setupIntent", SHARED757.clone())]).id("BillingPaymentMethodFinishRequestDto"));

pub static SHARED757: LazyLock<Schema> =
    LazyLock::new(|| string().min(1.0).describe("The card setup whose bank check just finished"));

pub static BILLING_PAYMENT_METHOD_REPLACE_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("confirmationToken", SHARED758.clone())]).id("BillingPaymentMethodReplaceRequestDto"));

pub static SHARED758: LazyLock<Schema> =
    LazyLock::new(|| string().min(1.0).describe("The ConfirmationToken the card form made"));

pub static BILLING_PAYMENT_METHOD_RESULT_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("status", SHARED759.clone()), ("setupIntent", SHARED760.clone()), ("clientSecret", SHARED761.clone())])
        .id("BillingPaymentMethodResultDto")
});

pub static SHARED759: LazyLock<Schema> = LazyLock::new(|| enumeration(["replaced", "requires_action"]));

pub static SHARED760: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED761: LazyLock<Schema> =
    LazyLock::new(|| SHARED762.nullable().describe("For the bank check the browser must show, when one is needed"));

pub static SHARED762: LazyLock<Schema> = LazyLock::new(string);

pub static BILLING_PAYMENT_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("country", SHARED701.clone()), ("confirmationToken", SHARED763.clone())]).id("BillingPaymentRequestDto")
});

pub static SHARED763: LazyLock<Schema> =
    LazyLock::new(|| string().min(1.0).describe("The ConfirmationToken the card form made"));

pub static BILLING_PRICING_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("pricePerTerabyteMonth", SHARED764.clone()),
        ("currency", SHARED766.clone()),
        ("minimumMegabyteMonths", SHARED768.clone()),
        ("minimumMegabyteMonthsCharge", SHARED769.clone()),
        ("startsAt", SHARED771.clone()),
    ])
    .id("BillingPricingDto")
});

pub static SHARED764: LazyLock<Schema> = LazyLock::new(|| {
    SHARED765.nullable().describe(
        "Price per terabyte-month for new subscriptions, in cents/minor \
unit. Null when it cannot be read.",
    )
});

pub static SHARED765: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED766: LazyLock<Schema> = LazyLock::new(|| SHARED767.nullable().describe("Currency of the price"));

pub static SHARED767: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED768: LazyLock<Schema> =
    LazyLock::new(|| int().describe("The least usage a period with any usage is charged for"));

pub static SHARED769: LazyLock<Schema> = LazyLock::new(|| {
    SHARED770.nullable().describe(
        "What the least usage costs, in cents/minor unit. Null charges \
it at the price.",
    )
});

pub static SHARED770: LazyLock<Schema> = LazyLock::new(int);

pub static SHARED771: LazyLock<Schema> =
    LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable().describe("When usage starts being charged, in UTC"));

pub static BILLING_REDIRECT_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("url", SHARED772.clone())]).id("BillingRedirectDto"));

pub static SHARED772: LazyLock<Schema> = LazyLock::new(|| url().describe("Where to send the browser next"));

pub static BILLING_USAGE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("periods", SHARED773.clone())]).id("BillingUsageDto"));

pub static SHARED773: LazyLock<Schema> =
    LazyLock::new(|| array(SHARED774.clone()).describe("Billing periods with recorded usage, newest first"));

pub static SHARED774: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("periodStart", ISO_DATETIME_TO_DATE.clone()),
        ("periodEnd", ISO_DATETIME_TO_DATE.clone()),
        ("usage", array(object([("day", iso_date()), ("megabyteMonths", int())]))),
    ])
});

pub static EMAIL_AUDIENCE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("audience", EMAIL_AUDIENCE_DTO.clone()), ("category", SHARED792.clone())]).id("EmailAudienceRequestDto")
});

pub static EMAIL_AUDIENCE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("allUsers", SHARED775.clone()),
        ("includeDisabled", SHARED777.clone()),
        ("userIds", SHARED779.clone()),
        ("emails", SHARED781.clone()),
        ("featureFlags", SHARED784.clone()),
        ("connectionTypes", SHARED787.clone()),
        ("allowlistPending", SHARED790.clone()),
    ])
    .id("EmailAudienceDto")
});

pub static SHARED775: LazyLock<Schema> =
    LazyLock::new(|| SHARED776.default(JsValue::from(false)).describe("Every account"));

pub static SHARED776: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED777: LazyLock<Schema> = LazyLock::new(|| {
    SHARED778.default(JsValue::from(false)).describe(
        "Include disabled accounts in the user segments (explicit userIds \
are always included)",
    )
});

pub static SHARED778: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED779: LazyLock<Schema> =
    LazyLock::new(|| array(SHARED780.clone()).max(10000.0).default(JsValue::Array(vec![].into())));

pub static SHARED780: LazyLock<Schema> = LazyLock::new(uuid);

pub static SHARED781: LazyLock<Schema> = LazyLock::new(|| {
    SHARED782.default(JsValue::Array(vec![].into())).describe("Arbitrary addresses, with or without an account")
});

pub static SHARED782: LazyLock<Schema> = LazyLock::new(|| array(SHARED783.clone()).max(10000.0));

pub static SHARED783: LazyLock<Schema> = LazyLock::new(email);

pub static SHARED784: LazyLock<Schema> =
    LazyLock::new(|| SHARED785.default(JsValue::Array(vec![].into())).describe("Users whose resolved flag is on"));

pub static SHARED785: LazyLock<Schema> = LazyLock::new(|| array(SHARED786.clone()).max(50.0));

pub static SHARED786: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED787: LazyLock<Schema> =
    LazyLock::new(|| SHARED788.default(JsValue::Array(vec![].into())).describe("Users with a connection of type"));

pub static SHARED788: LazyLock<Schema> = LazyLock::new(|| array(SHARED789.clone()).max(10.0));

pub static SHARED789: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["immich", "standalone", "restic", "macos", "windows", "linux"]));

pub static SHARED790: LazyLock<Schema> = LazyLock::new(|| {
    SHARED791.default(JsValue::from(false)).describe("Allowlist entries with an email that have not signed up")
});

pub static SHARED791: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED792: LazyLock<Schema> = LazyLock::new(|| EMAIL_CATEGORY.default(JsValue::from("transactional")));

pub static EMAIL_CATEGORY: LazyLock<Schema> = LazyLock::new(|| {
    enumeration(["transactional", "marketing"])
        .describe(
            "transactional: account and service notices, sent to everyone \
selected. marketing: news and announcements, skips unsubscribed \
addresses and carries an unsubscribe link and List-Unsubscribe \
headers",
        )
        .id("EmailCategory")
});

pub static EMAIL_AUDIENCE_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("count", SHARED793.clone()),
        ("suppressedCount", SHARED794.clone()),
        ("withoutInviteCount", SHARED795.clone()),
        ("sample", SHARED796.clone()),
    ])
    .id("EmailAudienceResponseDto")
});

pub static SHARED793: LazyLock<Schema> = LazyLock::new(|| number().describe("Recipients after suppressions"));

pub static SHARED794: LazyLock<Schema> =
    LazyLock::new(|| number().describe("Addresses left out because they unsubscribed, complained or bounced"));

pub static SHARED795: LazyLock<Schema> = LazyLock::new(|| {
    number().describe(
        "Recipients with no unused allowlist invite; {{inviteCode}}/{{inviteUrl}} \
would be empty for them",
    )
});

pub static SHARED796: LazyLock<Schema> =
    LazyLock::new(|| array(EMAIL_RECIPIENT_DTO.clone()).describe("First recipients, sorted by email"));

pub static EMAIL_RECIPIENT_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("email", SHARED797.clone()),
        ("name", SHARED798.clone()),
        ("userId", SHARED799.clone()),
        ("inviteCode", SHARED800.clone()),
    ])
    .id("EmailRecipientDto")
});

pub static SHARED797: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED798: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED799: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED800: LazyLock<Schema> =
    LazyLock::new(|| SHARED801.nullable().describe("Unused allowlist invite code for this address, if any"));

pub static SHARED801: LazyLock<Schema> = LazyLock::new(string);

pub static EMAIL_CAMPAIGN_CREATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("subject", SHARED802.clone()),
        ("markdown", SHARED803.clone()),
        ("preview", SHARED804.clone()),
        ("category", EMAIL_CATEGORY.clone()),
        ("audience", EMAIL_AUDIENCE_DTO.clone()),
        ("expectedRecipientCount", SHARED806.clone()),
        ("scheduledAt", SHARED807.clone()),
    ])
    .id("EmailCampaignCreateRequestDto")
});

pub static SHARED802: LazyLock<Schema> = LazyLock::new(|| SHARED36.min(1.0).max(200.0));

pub static SHARED803: LazyLock<Schema> =
    LazyLock::new(|| string().max(100000.0).refine(closures::is_not_blank).error("The message is empty"));

pub static SHARED804: LazyLock<Schema> =
    LazyLock::new(|| SHARED805.optional().describe("Inbox preview line; defaults to the subject"));

pub static SHARED805: LazyLock<Schema> = LazyLock::new(|| SHARED36.max(200.0));

pub static SHARED806: LazyLock<Schema> = LazyLock::new(|| {
    int().min(1.0).describe(
        "Recipient count the sender confirmed; the send is refused if \
the audience resolved differently",
    )
});

pub static SHARED807: LazyLock<Schema> = LazyLock::new(|| {
    ISO_DATETIME_TO_DATE.optional().describe("Send at this time instead of now; recipients are fixed when scheduling")
});

pub static EMAIL_CAMPAIGN_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED808.clone()),
        ("category", SHARED809.clone()),
        ("subject", SHARED810.clone()),
        ("markdown", SHARED811.clone()),
        ("preview", SHARED812.clone()),
        ("audience", SHARED813.clone()),
        ("createdBy", SHARED814.clone()),
        ("recipientCount", SHARED815.clone()),
        ("pendingCount", SHARED816.clone()),
        ("sentCount", SHARED817.clone()),
        ("failedCount", SHARED818.clone()),
        ("suppressedCount", SHARED819.clone()),
        ("status", SHARED820.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
        ("updatedAt", ISO_DATETIME_TO_DATE.clone()),
        ("scheduledAt", SHARED821.clone()),
        ("startedAt", SHARED822.clone()),
        ("completedAt", SHARED823.clone()),
    ])
    .id("EmailCampaignDto")
});

pub static SHARED808: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED809: LazyLock<Schema> = LazyLock::new(|| EMAIL_CATEGORY.nullable());

pub static SHARED810: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED811: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED812: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED813: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("allUsers", SHARED775.clone()),
        ("includeDisabled", SHARED777.clone()),
        ("userIds", SHARED779.clone()),
        ("emails", SHARED781.clone()),
        ("featureFlags", SHARED784.clone()),
        ("connectionTypes", array(string())),
        ("allowlistPending", SHARED790.clone()),
    ])
});

pub static SHARED814: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED815: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED816: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED817: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED818: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED819: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED820: LazyLock<Schema> = LazyLock::new(|| {
    enumeration(["draft", "scheduled", "sending", "interrupted", "sent", "partial"]).describe(
        "interrupted: the process stopped mid-send; retry resumes the \
pending recipients",
    )
});

pub static SHARED821: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED822: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED823: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static EMAIL_CAMPAIGN_LIST_QUERY_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("cursor", SHARED15.clone()), ("limit", SHARED16.clone()), ("stage", SHARED824.clone())])
        .id("EmailCampaignListQueryDto")
});

pub static SHARED824: LazyLock<Schema> = LazyLock::new(|| enumeration(["draft", "scheduled", "dispatched"]).optional());

pub static EMAIL_CAMPAIGN_LIST_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("items", SHARED825.clone()), ("nextCursor", SHARED826.clone())]).id("EmailCampaignListResponseDto")
});

pub static SHARED825: LazyLock<Schema> = LazyLock::new(|| array(EMAIL_CAMPAIGN_DTO.clone()));

pub static SHARED826: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static EMAIL_CAMPAIGN_RECIPIENT_LIST_QUERY_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("cursor", SHARED15.clone()), ("limit", SHARED16.clone()), ("status", SHARED827.clone())])
        .id("EmailCampaignRecipientListQueryDto")
});

pub static SHARED827: LazyLock<Schema> = LazyLock::new(|| SHARED828.optional());

pub static SHARED828: LazyLock<Schema> = LazyLock::new(|| enumeration(["pending", "sent", "failed", "suppressed"]));

pub static EMAIL_CAMPAIGN_RECIPIENT_LIST_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("items", SHARED829.clone()), ("nextCursor", SHARED836.clone())])
        .id("EmailCampaignRecipientListResponseDto")
});

pub static SHARED829: LazyLock<Schema> = LazyLock::new(|| array(EMAIL_CAMPAIGN_RECIPIENT_DTO.clone()));

pub static EMAIL_CAMPAIGN_RECIPIENT_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED830.clone()),
        ("email", SHARED831.clone()),
        ("name", SHARED832.clone()),
        ("userId", SHARED833.clone()),
        ("status", SHARED828.clone()),
        ("error", SHARED834.clone()),
        ("sentAt", SHARED835.clone()),
    ])
    .id("EmailCampaignRecipientDto")
});

pub static SHARED830: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED831: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED832: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED833: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED834: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED835: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED836: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static EMAIL_CAMPAIGN_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("campaign", EMAIL_CAMPAIGN_DTO.clone())]).id("EmailCampaignResponseDto"));

pub static EMAIL_CAMPAIGN_SEND_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("expectedRecipientCount", SHARED806.clone()), ("scheduledAt", SHARED807.clone())])
        .id("EmailCampaignSendRequestDto")
});

pub static EMAIL_DRAFT_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("subject", SHARED837.clone()),
        ("markdown", SHARED838.clone()),
        ("preview", SHARED839.clone()),
        ("category", SHARED840.clone()),
        ("audience", EMAIL_AUDIENCE_DTO.clone()),
    ])
    .id("EmailDraftRequestDto")
});

pub static SHARED837: LazyLock<Schema> = LazyLock::new(|| SHARED36.max(200.0).default(JsValue::from("")));

pub static SHARED838: LazyLock<Schema> = LazyLock::new(|| string().max(100000.0).default(JsValue::from("")));

pub static SHARED839: LazyLock<Schema> = LazyLock::new(|| SHARED36.max(200.0).optional());

pub static SHARED840: LazyLock<Schema> = LazyLock::new(|| EMAIL_CATEGORY.nullable().default(JsValue::Null));

pub static EMAIL_PREVIEW_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("subject", SHARED802.clone()),
        ("markdown", SHARED841.clone()),
        ("preview", SHARED804.clone()),
        ("category", SHARED842.clone()),
        ("recipient", SHARED843.clone()),
    ])
    .id("EmailPreviewRequestDto")
});

pub static SHARED841: LazyLock<Schema> = LazyLock::new(|| string().max(100000.0));

pub static SHARED842: LazyLock<Schema> = LazyLock::new(|| EMAIL_CATEGORY.default(JsValue::from("transactional")));

pub static SHARED843: LazyLock<Schema> =
    LazyLock::new(|| object([("email", SHARED797.clone()), ("name", SHARED798.clone())]).optional());

pub static EMAIL_PREVIEW_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("subject", SHARED844.clone()), ("html", SHARED845.clone()), ("text", SHARED846.clone())])
        .id("EmailPreviewResponseDto")
});

pub static SHARED844: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED845: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED846: LazyLock<Schema> = LazyLock::new(string);

pub static EMAIL_SUPPRESSION_CREATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("email", SHARED847.clone()), ("reason", SHARED848.clone()), ("detail", SHARED850.clone())])
        .id("EmailSuppressionCreateRequestDto")
});

pub static SHARED847: LazyLock<Schema> = LazyLock::new(email);

pub static SHARED848: LazyLock<Schema> = LazyLock::new(|| SHARED849.default(JsValue::from("unsubscribed")));

pub static SHARED849: LazyLock<Schema> = LazyLock::new(|| enumeration(["unsubscribed", "complained", "bounced"]));

pub static SHARED850: LazyLock<Schema> = LazyLock::new(|| SHARED36.max(500.0).optional());

pub static EMAIL_SUPPRESSION_LIST_QUERY_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("cursor", SHARED15.clone()), ("limit", SHARED16.clone()), ("q", SHARED851.clone())])
        .id("EmailSuppressionListQueryDto")
});

pub static SHARED851: LazyLock<Schema> = LazyLock::new(|| SHARED36.max(200.0).optional());

pub static EMAIL_SUPPRESSION_LIST_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("items", SHARED852.clone()), ("nextCursor", SHARED857.clone())]).id("EmailSuppressionListResponseDto")
});

pub static SHARED852: LazyLock<Schema> = LazyLock::new(|| array(EMAIL_SUPPRESSION_DTO.clone()));

pub static EMAIL_SUPPRESSION_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED853.clone()),
        ("email", SHARED854.clone()),
        ("reason", SHARED849.clone()),
        ("source", SHARED855.clone()),
        ("detail", SHARED856.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
    ])
    .id("EmailSuppressionDto")
});

pub static SHARED853: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED854: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED855: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED856: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED857: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static EMAIL_SUPPRESSION_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("suppression", EMAIL_SUPPRESSION_DTO.clone())]).id("EmailSuppressionResponseDto"));

pub static EMAIL_TEST_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("subject", SHARED802.clone()),
        ("markdown", SHARED841.clone()),
        ("preview", SHARED804.clone()),
        ("category", SHARED842.clone()),
        ("to", SHARED858.clone()),
        ("name", SHARED859.clone()),
    ])
    .id("EmailTestRequestDto")
});

pub static SHARED858: LazyLock<Schema> = LazyLock::new(email);

pub static SHARED859: LazyLock<Schema> = LazyLock::new(|| SHARED36.max(200.0).optional());

pub static CURSOR_PAGINATION_DTO_VARIANT: LazyLock<Schema> =
    LazyLock::new(|| object([("cursor", SHARED15.clone()), ("limit", SHARED16.clone())]).id("CursorPaginationDto"));

pub static SHARED860: LazyLock<Schema> = LazyLock::new(|| string().regex(r#"^[1-9]\d{16,19}$"#, ""));

pub static SHARED861: LazyLock<Schema> = LazyLock::new(|| array(SHARED860.clone()).max(250.0));

pub static STORAGE_OFFER_CLAIMS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("history", SHARED862.clone()), ("claims", SHARED863.clone())]).id("StorageOfferClaimsDto")
});

pub static SHARED862: LazyLock<Schema> = LazyLock::new(|| {
    array(object([
        ("changedBy", string()),
        ("changedAt", string()),
        ("upgraded", number()),
        ("changedFields", array(string())),
        ("name", string()),
        ("freeGigabytes", SHARED74.clone()),
        ("requiresSubscription", boolean()),
        ("keepMinimum", boolean()),
        ("endsAt", string().nullable()),
    ]))
});

pub static SHARED863: LazyLock<Schema> = LazyLock::new(|| {
    array(object([
        ("entitlementId", uuid().nullable()),
        ("userId", uuid().nullable()),
        ("email", string().nullable()),
        ("discordUserId", SHARED860.clone()),
        ("claimedAt", ISO_DATETIME_TO_DATE.clone()),
        ("freeGigabytes", SHARED74.nullable()),
        ("requiresSubscription", boolean().nullable()),
        ("keepMinimum", boolean().nullable()),
        ("endsAt", ISO_DATETIME_TO_DATE.nullable()),
        ("revokedAt", ISO_DATETIME_TO_DATE.nullable()),
        ("storedBytes", number().nullable()),
    ]))
});

pub static STORAGE_OFFER_CREATE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    strict_object([
        ("name", SHARED864.clone()),
        ("freeGigabytes", SHARED74.clone()),
        ("requiresSubscription", SHARED865.clone()),
        ("keepMinimum", SHARED866.clone()),
        ("endsAt", SHARED867.clone()),
        ("roleIds", SHARED868.clone()),
        ("discordUserIds", SHARED869.clone()),
        ("emailTemplate", SHARED870.clone()),
    ])
    .refine(closures::has_offer_target)
    .error("Choose at least one Discord role or user")
    .refine(closures::keeps_minimum_with_subscription)
    .error("Keeping the base price requires a subscription")
    .id("StorageOfferCreateDto")
});

pub static SHARED864: LazyLock<Schema> = LazyLock::new(|| string().trim().min(1.0).max(100.0));

pub static SHARED865: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED866: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED867: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED868: LazyLock<Schema> = LazyLock::new(|| array(SHARED860.clone()).max(250.0));

pub static SHARED869: LazyLock<Schema> = LazyLock::new(|| array(SHARED860.clone()).max(1000.0));

pub static SHARED870: LazyLock<Schema> = LazyLock::new(|| enumeration(["generic", "thank_you"]).nullable());

pub static STORAGE_OFFER_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("name", SHARED864.clone()),
        ("freeGigabytes", SHARED74.clone()),
        ("requiresSubscription", SHARED865.clone()),
        ("keepMinimum", SHARED866.clone()),
        ("endsAt", SHARED867.clone()),
        ("roleIds", SHARED868.clone()),
        ("discordUserIds", SHARED869.clone()),
        ("emailTemplate", SHARED870.clone()),
        ("id", SHARED871.clone()),
        ("createdAt", ISO_DATETIME_TO_DATE.clone()),
        ("createdBy", SHARED872.clone()),
        ("closedAt", SHARED873.clone()),
        ("closedBy", SHARED874.clone()),
        ("revision", SHARED875.clone()),
        ("claimCount", SHARED876.clone()),
    ])
    .id("StorageOfferDto")
});

pub static SHARED871: LazyLock<Schema> = LazyLock::new(uuid);

pub static SHARED872: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED873: LazyLock<Schema> = LazyLock::new(|| ISO_DATETIME_TO_DATE.nullable());

pub static SHARED874: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED875: LazyLock<Schema> = LazyLock::new(|| int().gt(0.0));

pub static SHARED876: LazyLock<Schema> = LazyLock::new(number);

pub static STORAGE_OFFER_LIST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("offers", SHARED877.clone())]).id("StorageOfferListDto"));

pub static SHARED877: LazyLock<Schema> = LazyLock::new(|| array(STORAGE_OFFER_DTO.clone()));

pub static STORAGE_OFFER_UPDATE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    strict_object([
        ("name", SHARED864.clone()),
        ("freeGigabytes", SHARED74.clone()),
        ("requiresSubscription", SHARED865.clone()),
        ("keepMinimum", SHARED866.clone()),
        ("endsAt", SHARED867.clone()),
        ("roleIds", SHARED868.clone()),
        ("discordUserIds", SHARED869.clone()),
        ("emailTemplate", SHARED870.clone()),
        ("expectedRevision", SHARED878.clone()),
        ("expectedClaimCount", SHARED879.clone()),
        ("upgradeCount", SHARED880.clone()),
    ])
    .refine(closures::has_offer_target)
    .error("Choose at least one Discord role or user")
    .refine(closures::keeps_minimum_with_subscription)
    .error("Keeping the base price requires a subscription")
    .id("StorageOfferUpdateDto")
});

pub static SHARED878: LazyLock<Schema> = LazyLock::new(|| int().gt(0.0));

pub static SHARED879: LazyLock<Schema> = LazyLock::new(|| int().min(0.0));

pub static SHARED880: LazyLock<Schema> = LazyLock::new(|| int().min(0.0));

pub static DTOS: LazyLock<Vec<(&str, Dto)>> = LazyLock::new(|| {
    vec![
        (
            "admin/allowlist/AllowlistAddRequestDto",
            Dto::new("AllowlistAddRequestDto", ALLOWLIST_ADD_REQUEST_DTO.clone()),
        ),
        (
            "admin/allowlist/AllowlistEntriesResponseDto",
            Dto::new("AllowlistEntriesResponseDto", ALLOWLIST_ENTRIES_RESPONSE_DTO.clone()),
        ),
        ("admin/allowlist/AllowlistEntryDto", Dto::new("AllowlistEntryDto", ALLOWLIST_ENTRY_DTO.clone())),
        (
            "admin/allowlist/AllowlistEntryResponseDto",
            Dto::new("AllowlistEntryResponseDto", ALLOWLIST_ENTRY_RESPONSE_DTO.clone()),
        ),
        (
            "admin/allowlist/AllowlistInviteBatchRequestDto",
            Dto::new("AllowlistInviteBatchRequestDto", ALLOWLIST_INVITE_BATCH_REQUEST_DTO.clone()),
        ),
        (
            "admin/allowlist/AllowlistInviteRequestDto",
            Dto::new("AllowlistInviteRequestDto", ALLOWLIST_INVITE_REQUEST_DTO.clone()),
        ),
        ("admin/allowlist/AllowlistListQueryDto", Dto::new("AllowlistListQueryDto", ALLOWLIST_LIST_QUERY_DTO.clone())),
        (
            "admin/allowlist/AllowlistListResponseDto",
            Dto::new("AllowlistListResponseDto", ALLOWLIST_LIST_RESPONSE_DTO.clone()),
        ),
        ("admin/announcement/AdminAnnouncementDto", Dto::new("AdminAnnouncementDto", ADMIN_ANNOUNCEMENT_DTO.clone())),
        (
            "admin/announcement/AnnouncementCreateRequestDto",
            Dto::new("AnnouncementCreateRequestDto", ANNOUNCEMENT_CREATE_REQUEST_DTO.clone()),
        ),
        (
            "admin/announcement/AnnouncementListResponseDto",
            Dto::new("AnnouncementListResponseDto", ANNOUNCEMENT_LIST_RESPONSE_DTO.clone()),
        ),
        (
            "admin/announcement/AnnouncementResponseDto",
            Dto::new("AnnouncementResponseDto", ANNOUNCEMENT_RESPONSE_DTO.clone()),
        ),
        (
            "admin/announcement/AnnouncementUpdateRequestDto",
            Dto::new("AnnouncementUpdateRequestDto", ANNOUNCEMENT_UPDATE_REQUEST_DTO.clone()),
        ),
        (
            "admin/billing/BillingDomainEntitlementCreateDto",
            Dto::new("BillingDomainEntitlementCreateDto", BILLING_DOMAIN_ENTITLEMENT_CREATE_DTO.clone()),
        ),
        ("admin/billing/BillingEntitlementDto", Dto::new("BillingEntitlementDto", BILLING_ENTITLEMENT_DTO.clone())),
        (
            "admin/billing/BillingEntitlementListDto",
            Dto::new("BillingEntitlementListDto", BILLING_ENTITLEMENT_LIST_DTO.clone()),
        ),
        ("admin/billing/BillingOverviewDto", Dto::new("BillingOverviewDto", BILLING_OVERVIEW_DTO.clone())),
        (
            "admin/billing/BillingPaymentFailureDetailsDto",
            Dto::new("BillingPaymentFailureDetailsDto", BILLING_PAYMENT_FAILURE_DETAILS_DTO.clone()),
        ),
        ("admin/billing/UserBillingCancelDto", Dto::new("UserBillingCancelDto", USER_BILLING_CANCEL_DTO.clone())),
        (
            "admin/billing/UserBillingEntitlementCreateDto",
            Dto::new("UserBillingEntitlementCreateDto", USER_BILLING_ENTITLEMENT_CREATE_DTO.clone()),
        ),
        (
            "admin/billing/UserBillingEntitlementCreatedDto",
            Dto::new("UserBillingEntitlementCreatedDto", USER_BILLING_ENTITLEMENT_CREATED_DTO.clone()),
        ),
        (
            "admin/billing/UserBillingEntitlementsDto",
            Dto::new("UserBillingEntitlementsDto", USER_BILLING_ENTITLEMENTS_DTO.clone()),
        ),
        (
            "admin/billing/UserBillingProviderUrlDto",
            Dto::new("UserBillingProviderUrlDto", USER_BILLING_PROVIDER_URL_DTO.clone()),
        ),
        ("admin/billing/UserBillingReasonDto", Dto::new("UserBillingReasonDto", USER_BILLING_REASON_DTO.clone())),
        ("admin/billing/UserBillingResponseDto", Dto::new("UserBillingResponseDto", USER_BILLING_RESPONSE_DTO.clone())),
        (
            "admin/columbo/ColumboInvestigateRequestDto",
            Dto::new("ColumboInvestigateRequestDto", COLUMBO_INVESTIGATE_REQUEST_DTO.clone()),
        ),
        (
            "admin/columbo/ColumboInvestigationDto",
            Dto::new("ColumboInvestigationDto", COLUMBO_INVESTIGATION_DTO.clone()),
        ),
        ("admin/connection/ConnectionAdminDto", Dto::new("ConnectionAdminDto", CONNECTION_ADMIN_DTO.clone())),
        (
            "admin/connection/ConnectionListResponseDto",
            Dto::new("ConnectionListResponseDto", CONNECTION_LIST_RESPONSE_DTO.clone()),
        ),
        (
            "admin/discordInvite/DiscordInviteBatchCancelQueryDto",
            Dto::new("DiscordInviteBatchCancelQueryDto", DISCORD_INVITE_BATCH_CANCEL_QUERY_DTO.clone()),
        ),
        (
            "admin/discordInvite/DiscordInviteBatchCancelResponseDto",
            Dto::new("DiscordInviteBatchCancelResponseDto", DISCORD_INVITE_BATCH_CANCEL_RESPONSE_DTO.clone()),
        ),
        (
            "admin/discordInvite/DiscordInviteBatchDto",
            Dto::new("DiscordInviteBatchDto", DISCORD_INVITE_BATCH_DTO.clone()),
        ),
        (
            "admin/discordInvite/DiscordInviteBatchListResponseDto",
            Dto::new("DiscordInviteBatchListResponseDto", DISCORD_INVITE_BATCH_LIST_RESPONSE_DTO.clone()),
        ),
        (
            "admin/discordInvite/DiscordInviteClaimDto",
            Dto::new("DiscordInviteClaimDto", DISCORD_INVITE_CLAIM_DTO.clone()),
        ),
        (
            "admin/discordInvite/DiscordInviteClaimListResponseDto",
            Dto::new("DiscordInviteClaimListResponseDto", DISCORD_INVITE_CLAIM_LIST_RESPONSE_DTO.clone()),
        ),
        ("admin/family/FamilyAdminDto", Dto::new("FamilyAdminDto", FAMILY_ADMIN_DTO.clone())),
        (
            "admin/family/UserFamilyLiftWaitRequestDto",
            Dto::new("UserFamilyLiftWaitRequestDto", USER_FAMILY_LIFT_WAIT_REQUEST_DTO.clone()),
        ),
        ("admin/family/UserFamilyResponseDto", Dto::new("UserFamilyResponseDto", USER_FAMILY_RESPONSE_DTO.clone())),
        (
            "admin/features/FeatureEnableBatchRequestDto",
            Dto::new("FeatureEnableBatchRequestDto", FEATURE_ENABLE_BATCH_REQUEST_DTO.clone()),
        ),
        (
            "admin/features/FeatureEnableBatchResponseDto",
            Dto::new("FeatureEnableBatchResponseDto", FEATURE_ENABLE_BATCH_RESPONSE_DTO.clone()),
        ),
        ("admin/features/FeatureFlagDefDto", Dto::new("FeatureFlagDefDto", FEATURE_FLAG_DEF_DTO.clone())),
        (
            "admin/features/FeatureFlagListResponseDto",
            Dto::new("FeatureFlagListResponseDto", FEATURE_FLAG_LIST_RESPONSE_DTO.clone()),
        ),
        ("admin/features/FeatureOverrideDto", Dto::new("FeatureOverrideDto", FEATURE_OVERRIDE_DTO.clone())),
        (
            "admin/features/FeatureOverrideSetRequestDto",
            Dto::new("FeatureOverrideSetRequestDto", FEATURE_OVERRIDE_SET_REQUEST_DTO.clone()),
        ),
        ("admin/features/FeatureUserDto", Dto::new("FeatureUserDto", FEATURE_USER_DTO.clone())),
        (
            "admin/features/FeatureUsersResponseDto",
            Dto::new("FeatureUsersResponseDto", FEATURE_USERS_RESPONSE_DTO.clone()),
        ),
        (
            "admin/features/UserFeaturesResponseDto",
            Dto::new("UserFeaturesResponseDto", USER_FEATURES_RESPONSE_DTO.clone()),
        ),
        ("admin/features/UserTestingGroupDto", Dto::new("UserTestingGroupDto", USER_TESTING_GROUP_DTO.clone())),
        (
            "admin/inviteCode/InviteCodeCreateRequestDto",
            Dto::new("InviteCodeCreateRequestDto", INVITE_CODE_CREATE_REQUEST_DTO.clone()),
        ),
        ("admin/inviteCode/InviteCodeDto", Dto::new("InviteCodeDto", INVITE_CODE_DTO.clone())),
        (
            "admin/inviteCode/InviteCodeGetResponseDto",
            Dto::new("InviteCodeGetResponseDto", INVITE_CODE_GET_RESPONSE_DTO.clone()),
        ),
        (
            "admin/inviteCode/InviteCodeListResponseDto",
            Dto::new("InviteCodeListResponseDto", INVITE_CODE_LIST_RESPONSE_DTO.clone()),
        ),
        ("admin/inviteCode/InviteCodeResponseDto", Dto::new("InviteCodeResponseDto", INVITE_CODE_RESPONSE_DTO.clone())),
        ("admin/repository/RepositoryAdminDto", Dto::new("RepositoryAdminDto", REPOSITORY_ADMIN_DTO.clone())),
        (
            "admin/repository/RepositoryCreateRequestDto",
            Dto::new("RepositoryCreateRequestDto", REPOSITORY_CREATE_REQUEST_DTO.clone()),
        ),
        (
            "admin/repository/RepositoryCreateResponseDto",
            Dto::new("RepositoryCreateResponseDto", REPOSITORY_CREATE_RESPONSE_DTO.clone()),
        ),
        (
            "admin/repository/RepositoryGetResponseDto",
            Dto::new("RepositoryGetResponseDto", REPOSITORY_GET_RESPONSE_DTO.clone()),
        ),
        (
            "admin/repository/RepositoryListQueryDto",
            Dto::new("RepositoryListQueryDto", REPOSITORY_LIST_QUERY_DTO.clone()),
        ),
        (
            "admin/repository/RepositoryListResponseDto",
            Dto::new("RepositoryListResponseDto", REPOSITORY_LIST_RESPONSE_DTO.clone()),
        ),
        ("admin/repository/RepositoryMetricsDto", Dto::new("RepositoryMetricsDto", REPOSITORY_METRICS_DTO.clone())),
        ("admin/repository/RepositoryOwnerDto", Dto::new("RepositoryOwnerDto", REPOSITORY_OWNER_DTO.clone())),
        (
            "admin/repository/RepositoryUpdateRequestDto",
            Dto::new("RepositoryUpdateRequestDto", REPOSITORY_UPDATE_REQUEST_DTO.clone()),
        ),
        (
            "admin/repository/RepositoryUpdateResponseDto",
            Dto::new("RepositoryUpdateResponseDto", REPOSITORY_UPDATE_RESPONSE_DTO.clone()),
        ),
        (
            "admin/repository/RepositoryUrlResponseDto",
            Dto::new("RepositoryUrlResponseDto", REPOSITORY_URL_RESPONSE_DTO.clone()),
        ),
        ("admin/session/SessionDto", Dto::new("SessionDto", SESSION_DTO.clone())),
        ("admin/session/SessionListResponseDto", Dto::new("SessionListResponseDto", SESSION_LIST_RESPONSE_DTO.clone())),
        ("admin/settings/SettingsEntryDto", Dto::new("SettingsEntryDto", SETTINGS_ENTRY_DTO.clone())),
        (
            "admin/settings/SettingsEntryResponseDto",
            Dto::new("SettingsEntryResponseDto", SETTINGS_ENTRY_RESPONSE_DTO.clone()),
        ),
        (
            "admin/settings/SettingsListResponseDto",
            Dto::new("SettingsListResponseDto", SETTINGS_LIST_RESPONSE_DTO.clone()),
        ),
        ("admin/settings/SettingsValueDto", Dto::new("SettingsValueDto", SETTINGS_VALUE_DTO.clone())),
        ("admin/stats/StatsResponseDto", Dto::new("StatsResponseDto", STATS_RESPONSE_DTO.clone())),
        (
            "admin/supportLog/SupportLogSessionAdminDto",
            Dto::new("SupportLogSessionAdminDto", SUPPORT_LOG_SESSION_ADMIN_DTO.clone()),
        ),
        (
            "admin/supportLog/SupportLogSessionListResponseDto",
            Dto::new("SupportLogSessionListResponseDto", SUPPORT_LOG_SESSION_LIST_RESPONSE_DTO.clone()),
        ),
        (
            "admin/testingGroup/TestingGroupCreateRequestDto",
            Dto::new("TestingGroupCreateRequestDto", TESTING_GROUP_CREATE_REQUEST_DTO.clone()),
        ),
        ("admin/testingGroup/TestingGroupDto", Dto::new("TestingGroupDto", TESTING_GROUP_DTO.clone())),
        (
            "admin/testingGroup/TestingGroupGetResponseDto",
            Dto::new("TestingGroupGetResponseDto", TESTING_GROUP_GET_RESPONSE_DTO.clone()),
        ),
        (
            "admin/testingGroup/TestingGroupInviteLinkCreateRequestDto",
            Dto::new("TestingGroupInviteLinkCreateRequestDto", TESTING_GROUP_INVITE_LINK_CREATE_REQUEST_DTO.clone()),
        ),
        (
            "admin/testingGroup/TestingGroupInviteLinkDto",
            Dto::new("TestingGroupInviteLinkDto", TESTING_GROUP_INVITE_LINK_DTO.clone()),
        ),
        (
            "admin/testingGroup/TestingGroupInviteLinkResponseDto",
            Dto::new("TestingGroupInviteLinkResponseDto", TESTING_GROUP_INVITE_LINK_RESPONSE_DTO.clone()),
        ),
        (
            "admin/testingGroup/TestingGroupListResponseDto",
            Dto::new("TestingGroupListResponseDto", TESTING_GROUP_LIST_RESPONSE_DTO.clone()),
        ),
        (
            "admin/testingGroup/TestingGroupMemberDto",
            Dto::new("TestingGroupMemberDto", TESTING_GROUP_MEMBER_DTO.clone()),
        ),
        (
            "admin/testingGroup/TestingGroupMembersAddRequestDto",
            Dto::new("TestingGroupMembersAddRequestDto", TESTING_GROUP_MEMBERS_ADD_REQUEST_DTO.clone()),
        ),
        (
            "admin/testingGroup/TestingGroupMembersAddResponseDto",
            Dto::new("TestingGroupMembersAddResponseDto", TESTING_GROUP_MEMBERS_ADD_RESPONSE_DTO.clone()),
        ),
        (
            "admin/testingGroup/TestingGroupResponseDto",
            Dto::new("TestingGroupResponseDto", TESTING_GROUP_RESPONSE_DTO.clone()),
        ),
        (
            "admin/testingGroup/TestingGroupUpdateRequestDto",
            Dto::new("TestingGroupUpdateRequestDto", TESTING_GROUP_UPDATE_REQUEST_DTO.clone()),
        ),
        (
            "admin/user/UserAccountDeletionRequestDto",
            Dto::new("UserAccountDeletionRequestDto", USER_ACCOUNT_DELETION_REQUEST_DTO.clone()),
        ),
        ("admin/user/UserDiscordLinkDto", Dto::new("UserDiscordLinkDto", USER_DISCORD_LINK_DTO.clone())),
        (
            "admin/user/UserDiscordLinkRequestDto",
            Dto::new("UserDiscordLinkRequestDto", USER_DISCORD_LINK_REQUEST_DTO.clone()),
        ),
        ("admin/user/UserDto", Dto::new("UserDto", USER_DTO.clone())),
        ("admin/user/UserGetResponseDto", Dto::new("UserGetResponseDto", USER_GET_RESPONSE_DTO.clone())),
        ("admin/user/UserListQueryDto", Dto::new("UserListQueryDto", USER_LIST_QUERY_DTO.clone())),
        ("admin/user/UserListResponseDto", Dto::new("UserListResponseDto", USER_LIST_RESPONSE_DTO.clone())),
        ("admin/user/UserUpdateRequestDto", Dto::new("UserUpdateRequestDto", USER_UPDATE_REQUEST_DTO.clone())),
        ("admin/user/UserUpdateResponseDto", Dto::new("UserUpdateResponseDto", USER_UPDATE_RESPONSE_DTO.clone())),
        ("api/announcement/AnnouncementDto", Dto::new("AnnouncementDto", ANNOUNCEMENT_DTO.clone())),
        ("api/announcement/AnnouncementListDto", Dto::new("AnnouncementListDto", ANNOUNCEMENT_LIST_DTO.clone())),
        (
            "api/announcement/AnnouncementListQueryDto",
            Dto::new("AnnouncementListQueryDto", ANNOUNCEMENT_LIST_QUERY_DTO.clone()),
        ),
        (
            "api/apiToken/ApiTokenCreateRequestDto",
            Dto::new("ApiTokenCreateRequestDto", API_TOKEN_CREATE_REQUEST_DTO.clone()),
        ),
        (
            "api/apiToken/ApiTokenCreateResponseDto",
            Dto::codec("ApiTokenCreateResponseDto", API_TOKEN_CREATE_RESPONSE_DTO.clone()),
        ),
        ("api/apiToken/ApiTokenDto", Dto::codec("ApiTokenDto", API_TOKEN_DTO.clone())),
        (
            "api/apiToken/ApiTokenListResponseDto",
            Dto::codec("ApiTokenListResponseDto", API_TOKEN_LIST_RESPONSE_DTO.clone()),
        ),
        (
            "api/apiToken/ApiTokenRotateRequestDto",
            Dto::new("ApiTokenRotateRequestDto", API_TOKEN_ROTATE_REQUEST_DTO.clone()),
        ),
        (
            "api/apiToken/ApiTokenUpdateRequestDto",
            Dto::new("ApiTokenUpdateRequestDto", API_TOKEN_UPDATE_REQUEST_DTO.clone()),
        ),
        ("api/auth/AuthDto", Dto::new("AuthDto", AUTH_DTO.clone())),
        ("api/auth/DeviceFlowEventDto", Dto::new("DeviceFlowEventDto", DEVICE_FLOW_EVENT_DTO.clone())),
        (
            "api/auth/DeviceFlowIdentityPollRequestDto",
            Dto::new("DeviceFlowIdentityPollRequestDto", DEVICE_FLOW_IDENTITY_POLL_REQUEST_DTO.clone()),
        ),
        ("api/auth/DeviceFlowPollDto", Dto::new("DeviceFlowPollDto", DEVICE_FLOW_POLL_DTO.clone())),
        (
            "api/auth/DeviceFlowPollRequestDto",
            Dto::new("DeviceFlowPollRequestDto", DEVICE_FLOW_POLL_REQUEST_DTO.clone()),
        ),
        ("api/auth/DeviceFlowStartDto", Dto::new("DeviceFlowStartDto", DEVICE_FLOW_START_DTO.clone())),
        (
            "api/backupNotification/BackupNotificationPreferencesUpdateDto",
            Dto::new("BackupNotificationPreferencesUpdateDto", BACKUP_NOTIFICATION_PREFERENCES_UPDATE_DTO.clone()),
        ),
        (
            "api/backupNotification/BackupNotificationSettingsDto",
            Dto::new("BackupNotificationSettingsDto", BACKUP_NOTIFICATION_SETTINGS_DTO.clone()),
        ),
        (
            "api/connection/ConnectionAdoptRequestDto",
            Dto::new("ConnectionAdoptRequestDto", CONNECTION_ADOPT_REQUEST_DTO.clone()),
        ),
        (
            "api/connection/ConnectionCreateRequestDto",
            Dto::new("ConnectionCreateRequestDto", CONNECTION_CREATE_REQUEST_DTO.clone()),
        ),
        (
            "api/connection/ConnectionDeleteQueryDto",
            Dto::new("ConnectionDeleteQueryDto", CONNECTION_DELETE_QUERY_DTO.clone()),
        ),
        ("api/connection/ConnectionDto", Dto::new("ConnectionDto", CONNECTION_DTO.clone())),
        (
            "api/connection/ConnectionListResponseDto",
            Dto::codec("ConnectionListResponseDto", CONNECTION_LIST_RESPONSE_DTO_VARIANT.clone()),
        ),
        ("api/connection/ConnectionResponseDto", Dto::new("ConnectionResponseDto", CONNECTION_RESPONSE_DTO.clone())),
        (
            "api/connection/ConnectionUpdateRequestDto",
            Dto::new("ConnectionUpdateRequestDto", CONNECTION_UPDATE_REQUEST_DTO.clone()),
        ),
        (
            "api/discord/DiscordInviteBatchCreateDto",
            Dto::new("DiscordInviteBatchCreateDto", DISCORD_INVITE_BATCH_CREATE_DTO.clone()),
        ),
        (
            "api/discord/DiscordInviteBatchDto",
            Dto::new("DiscordInviteBatchDto", DISCORD_INVITE_BATCH_DTO_VARIANT.clone()),
        ),
        (
            "api/discord/DiscordInviteBatchListDto",
            Dto::new("DiscordInviteBatchListDto", DISCORD_INVITE_BATCH_LIST_DTO.clone()),
        ),
        (
            "api/discord/DiscordInviteBatchMessageDto",
            Dto::new("DiscordInviteBatchMessageDto", DISCORD_INVITE_BATCH_MESSAGE_DTO.clone()),
        ),
        (
            "api/discord/DiscordInviteBatchStatusDto",
            Dto::new("DiscordInviteBatchStatusDto", DISCORD_INVITE_BATCH_STATUS_DTO.clone()),
        ),
        ("api/discord/DiscordInviteCreateDto", Dto::new("DiscordInviteCreateDto", DISCORD_INVITE_CREATE_DTO.clone())),
        (
            "api/discord/DiscordInviteCreatedDto",
            Dto::new("DiscordInviteCreatedDto", DISCORD_INVITE_CREATED_DTO.clone()),
        ),
        (
            "api/discord/DiscordInviteResponseDto",
            Dto::new("DiscordInviteResponseDto", DISCORD_INVITE_RESPONSE_DTO.clone()),
        ),
        ("api/discord/DiscordLinkDto", Dto::new("DiscordLinkDto", DISCORD_LINK_DTO.clone())),
        (
            "api/discord/DiscordLinkRequestCreateDto",
            Dto::new("DiscordLinkRequestCreateDto", DISCORD_LINK_REQUEST_CREATE_DTO.clone()),
        ),
        (
            "api/discord/DiscordLinkRequestCreatedDto",
            Dto::new("DiscordLinkRequestCreatedDto", DISCORD_LINK_REQUEST_CREATED_DTO.clone()),
        ),
        (
            "api/discord/DiscordLinkRequestResponseDto",
            Dto::new("DiscordLinkRequestResponseDto", DISCORD_LINK_REQUEST_RESPONSE_DTO.clone()),
        ),
        (
            "api/discord/DiscordLinkUsernameUpdateDto",
            Dto::new("DiscordLinkUsernameUpdateDto", DISCORD_LINK_USERNAME_UPDATE_DTO.clone()),
        ),
        (
            "api/discord/DiscordPendingTestersDto",
            Dto::new("DiscordPendingTestersDto", DISCORD_PENDING_TESTERS_DTO.clone()),
        ),
        ("api/discord/DiscordSupportModeDto", Dto::new("DiscordSupportModeDto", DISCORD_SUPPORT_MODE_DTO.clone())),
        (
            "api/discord/DiscordSupportModeEnableDto",
            Dto::new("DiscordSupportModeEnableDto", DISCORD_SUPPORT_MODE_ENABLE_DTO.clone()),
        ),
        (
            "api/discord/DiscordSupportModeTicketListDto",
            Dto::new("DiscordSupportModeTicketListDto", DISCORD_SUPPORT_MODE_TICKET_LIST_DTO.clone()),
        ),
        ("api/discord/DiscordTesterGrantDto", Dto::new("DiscordTesterGrantDto", DISCORD_TESTER_GRANT_DTO.clone())),
        ("api/discord/DiscordTicketCreateDto", Dto::new("DiscordTicketCreateDto", DISCORD_TICKET_CREATE_DTO.clone())),
        ("api/discord/DiscordTicketDto", Dto::new("DiscordTicketDto", DISCORD_TICKET_DTO.clone())),
        ("api/discord/DiscordTicketListDto", Dto::new("DiscordTicketListDto", DISCORD_TICKET_LIST_DTO.clone())),
        ("api/discord/DiscordTicketUpdateDto", Dto::new("DiscordTicketUpdateDto", DISCORD_TICKET_UPDATE_DTO.clone())),
        ("api/discord/DiscordUserSummaryDto", Dto::new("DiscordUserSummaryDto", DISCORD_USER_SUMMARY_DTO.clone())),
        ("api/email/EmailSubscriptionDto", Dto::new("EmailSubscriptionDto", EMAIL_SUBSCRIPTION_DTO.clone())),
        ("api/email/EmailTokenQueryDto", Dto::new("EmailTokenQueryDto", EMAIL_TOKEN_QUERY_DTO.clone())),
        (
            "api/family/FamilyInviteCreateRequestDto",
            Dto::new("FamilyInviteCreateRequestDto", FAMILY_INVITE_CREATE_REQUEST_DTO.clone()),
        ),
        (
            "api/family/FamilyInviteCreateResponseDto",
            Dto::codec("FamilyInviteCreateResponseDto", FAMILY_INVITE_CREATE_RESPONSE_DTO.clone()),
        ),
        ("api/family/FamilyInviteDto", Dto::new("FamilyInviteDto", FAMILY_INVITE_DTO.clone())),
        ("api/family/FamilyInvitePreviewDto", Dto::codec("FamilyInvitePreviewDto", FAMILY_INVITE_PREVIEW_DTO.clone())),
        ("api/family/FamilyJoinRequestDto", Dto::new("FamilyJoinRequestDto", FAMILY_JOIN_REQUEST_DTO.clone())),
        ("api/family/FamilyMemberDto", Dto::new("FamilyMemberDto", FAMILY_MEMBER_DTO.clone())),
        ("api/family/FamilyResponseDto", Dto::codec("FamilyResponseDto", FAMILY_RESPONSE_DTO.clone())),
        ("api/meta/MetaClusterDto", Dto::new("MetaClusterDto", META_CLUSTER_DTO.clone())),
        ("api/meta/MetaConfigDto", Dto::new("MetaConfigDto", META_CONFIG_DTO.clone())),
        ("api/meta/MetaConfigOverridesDto", Dto::new("MetaConfigOverridesDto", META_CONFIG_OVERRIDES_DTO.clone())),
        ("api/meta/MetaResponseDto", Dto::new("MetaResponseDto", META_RESPONSE_DTO.clone())),
        ("api/meta/MetaSiteDto", Dto::new("MetaSiteDto", META_SITE_DTO.clone())),
        (
            "api/metrics/RepositoryMetricsHistoryDto",
            Dto::new("RepositoryMetricsHistoryDto", REPOSITORY_METRICS_HISTORY_DTO.clone()),
        ),
        (
            "api/metrics/RepositoryMetricsHistoryListResponseDto",
            Dto::new("RepositoryMetricsHistoryListResponseDto", REPOSITORY_METRICS_HISTORY_LIST_RESPONSE_DTO.clone()),
        ),
        (
            "api/metrics/SubmitBackupEndRequestDto",
            Dto::new("SubmitBackupEndRequestDto", SUBMIT_BACKUP_END_REQUEST_DTO.clone()),
        ),
        (
            "api/metrics/SubmitStructuredLogRequestDto",
            Dto::new("SubmitStructuredLogRequestDto", SUBMIT_STRUCTURED_LOG_REQUEST_DTO.clone()),
        ),
        (
            "api/metrics/SubmitUpdateSizeRequestDto",
            Dto::new("SubmitUpdateSizeRequestDto", SUBMIT_UPDATE_SIZE_REQUEST_DTO.clone()),
        ),
        ("api/pagination/CursorPaginationDto", Dto::new("CursorPaginationDto", CURSOR_PAGINATION_DTO.clone())),
        (
            "api/repository/RepositoryCreateRequestDto",
            Dto::new("RepositoryCreateRequestDto", REPOSITORY_CREATE_REQUEST_DTO_VARIANT.clone()),
        ),
        (
            "api/repository/RepositoryCreateResponseDto",
            Dto::new("RepositoryCreateResponseDto", REPOSITORY_CREATE_RESPONSE_DTO_VARIANT.clone()),
        ),
        (
            "api/repository/RepositoryCreateResticUrlDto",
            Dto::new("RepositoryCreateResticUrlDto", REPOSITORY_CREATE_RESTIC_URL_DTO.clone()),
        ),
        ("api/repository/RepositoryDto", Dto::new("RepositoryDto", REPOSITORY_DTO.clone())),
        (
            "api/repository/RepositoryGetResponseDto",
            Dto::new("RepositoryGetResponseDto", REPOSITORY_GET_RESPONSE_DTO_VARIANT.clone()),
        ),
        (
            "api/repository/RepositoryListResponseDto",
            Dto::new("RepositoryListResponseDto", REPOSITORY_LIST_RESPONSE_DTO_VARIANT.clone()),
        ),
        ("api/repository/RepositoryMeterDto", Dto::new("RepositoryMeterDto", REPOSITORY_METER_DTO.clone())),
        (
            "api/repository/RepositoryMetricsDto",
            Dto::new("RepositoryMetricsDto", REPOSITORY_METRICS_DTO_VARIANT.clone()),
        ),
        (
            "api/repository/RepositoryUpdateRequestDto",
            Dto::new("RepositoryUpdateRequestDto", REPOSITORY_UPDATE_REQUEST_DTO_VARIANT.clone()),
        ),
        (
            "api/repository/RepositoryUpdateResponseDto",
            Dto::new("RepositoryUpdateResponseDto", REPOSITORY_UPDATE_RESPONSE_DTO_VARIANT.clone()),
        ),
        (
            "api/repository/RepositoryWithMetricsDto",
            Dto::new("RepositoryWithMetricsDto", REPOSITORY_WITH_METRICS_DTO.clone()),
        ),
        (
            "api/repositorySchedule/RepositoryScheduleRequestDto",
            Dto::new("RepositoryScheduleRequestDto", REPOSITORY_SCHEDULE_REQUEST_DTO.clone()),
        ),
        ("api/session/UserSessionDto", Dto::codec("UserSessionDto", USER_SESSION_DTO.clone())),
        (
            "api/session/UserSessionListResponseDto",
            Dto::codec("UserSessionListResponseDto", USER_SESSION_LIST_RESPONSE_DTO.clone()),
        ),
        (
            "api/session/UserSessionRevokeOthersResponseDto",
            Dto::new("UserSessionRevokeOthersResponseDto", USER_SESSION_REVOKE_OTHERS_RESPONSE_DTO.clone()),
        ),
        (
            "api/supportLog/SupportLogSessionCreateRequestDto",
            Dto::new("SupportLogSessionCreateRequestDto", SUPPORT_LOG_SESSION_CREATE_REQUEST_DTO.clone()),
        ),
        (
            "api/supportLog/SupportLogSessionStatsRequestDto",
            Dto::new(
                "SupportLogSessionStatsRequestDto",
                object([
                    ("reportId", uuid()),
                    ("lines", int().min(0.0)),
                    ("bytes", int().min(0.0)),
                    ("batches", int().min(0.0)),
                    ("droppedLines", int().min(0.0)),
                    ("lastBatchAt", iso_datetime_offset().optional()),
                    ("finished", boolean().default(JsValue::from(false))),
                ]),
            ),
        ),
        (
            "api/supportLog/SupportLogSessionTokenDto",
            Dto::codec("SupportLogSessionTokenDto", SUPPORT_LOG_SESSION_TOKEN_DTO.clone()),
        ),
        (
            "api/testingGroup/TestingGroupInvitePreviewDto",
            Dto::new("TestingGroupInvitePreviewDto", TESTING_GROUP_INVITE_PREVIEW_DTO.clone()),
        ),
        (
            "api/testingGroup/TestingGroupJoinRequestDto",
            Dto::new("TestingGroupJoinRequestDto", TESTING_GROUP_JOIN_REQUEST_DTO.clone()),
        ),
        (
            "api/testingGroup/TestingGroupJoinResponseDto",
            Dto::new("TestingGroupJoinResponseDto", TESTING_GROUP_JOIN_RESPONSE_DTO.clone()),
        ),
        ("api/ticket/TicketCreateRequestDto", Dto::new("TicketCreateRequestDto", TICKET_CREATE_REQUEST_DTO.clone())),
        ("api/ticket/TicketCreateResponseDto", Dto::new("TicketCreateResponseDto", TICKET_CREATE_RESPONSE_DTO.clone())),
        ("api/ticket/TicketDto", Dto::new("TicketDto", TICKET_DTO.clone())),
        ("auth/AuthDto", Dto::new("AuthDto", AUTH_DTO_VARIANT.clone())),
        ("auth/CliTokenRequestDto", Dto::new("CliTokenRequestDto", CLI_TOKEN_REQUEST_DTO.clone())),
        ("auth/CliTokenResponseDto", Dto::new("CliTokenResponseDto", CLI_TOKEN_RESPONSE_DTO.clone())),
        ("billing/BillingCheckoutDto", Dto::new("BillingCheckoutDto", BILLING_CHECKOUT_DTO.clone())),
        (
            "billing/BillingCheckoutRequestDto",
            Dto::new("BillingCheckoutRequestDto", BILLING_CHECKOUT_REQUEST_DTO.clone()),
        ),
        ("billing/BillingCountriesDto", Dto::new("BillingCountriesDto", BILLING_COUNTRIES_DTO.clone())),
        ("billing/BillingDto", Dto::codec("BillingDto", BILLING_DTO.clone())),
        (
            "billing/BillingIpConfirmationQueryDto",
            Dto::new("BillingIpConfirmationQueryDto", BILLING_IP_CONFIRMATION_QUERY_DTO.clone()),
        ),
        ("billing/BillingPaymentDto", Dto::new("BillingPaymentDto", BILLING_PAYMENT_DTO.clone())),
        (
            "billing/BillingPaymentFinishRequestDto",
            Dto::new("BillingPaymentFinishRequestDto", BILLING_PAYMENT_FINISH_REQUEST_DTO.clone()),
        ),
        ("billing/BillingPaymentMethodDto", Dto::new("BillingPaymentMethodDto", BILLING_PAYMENT_METHOD_DTO.clone())),
        (
            "billing/BillingPaymentMethodFinishRequestDto",
            Dto::new("BillingPaymentMethodFinishRequestDto", BILLING_PAYMENT_METHOD_FINISH_REQUEST_DTO.clone()),
        ),
        (
            "billing/BillingPaymentMethodReplaceRequestDto",
            Dto::new("BillingPaymentMethodReplaceRequestDto", BILLING_PAYMENT_METHOD_REPLACE_REQUEST_DTO.clone()),
        ),
        (
            "billing/BillingPaymentMethodResultDto",
            Dto::new("BillingPaymentMethodResultDto", BILLING_PAYMENT_METHOD_RESULT_DTO.clone()),
        ),
        ("billing/BillingPaymentRequestDto", Dto::new("BillingPaymentRequestDto", BILLING_PAYMENT_REQUEST_DTO.clone())),
        ("billing/BillingPricingDto", Dto::codec("BillingPricingDto", BILLING_PRICING_DTO.clone())),
        ("billing/BillingRedirectDto", Dto::new("BillingRedirectDto", BILLING_REDIRECT_DTO.clone())),
        ("billing/BillingUsageDto", Dto::codec("BillingUsageDto", BILLING_USAGE_DTO.clone())),
        ("email/EmailAudienceRequestDto", Dto::new("EmailAudienceRequestDto", EMAIL_AUDIENCE_REQUEST_DTO.clone())),
        ("email/EmailAudienceResponseDto", Dto::new("EmailAudienceResponseDto", EMAIL_AUDIENCE_RESPONSE_DTO.clone())),
        (
            "email/EmailCampaignCreateRequestDto",
            Dto::new("EmailCampaignCreateRequestDto", EMAIL_CAMPAIGN_CREATE_REQUEST_DTO.clone()),
        ),
        ("email/EmailCampaignDto", Dto::new("EmailCampaignDto", EMAIL_CAMPAIGN_DTO.clone())),
        (
            "email/EmailCampaignListQueryDto",
            Dto::new("EmailCampaignListQueryDto", EMAIL_CAMPAIGN_LIST_QUERY_DTO.clone()),
        ),
        (
            "email/EmailCampaignListResponseDto",
            Dto::new("EmailCampaignListResponseDto", EMAIL_CAMPAIGN_LIST_RESPONSE_DTO.clone()),
        ),
        (
            "email/EmailCampaignRecipientListQueryDto",
            Dto::new("EmailCampaignRecipientListQueryDto", EMAIL_CAMPAIGN_RECIPIENT_LIST_QUERY_DTO.clone()),
        ),
        (
            "email/EmailCampaignRecipientListResponseDto",
            Dto::new("EmailCampaignRecipientListResponseDto", EMAIL_CAMPAIGN_RECIPIENT_LIST_RESPONSE_DTO.clone()),
        ),
        ("email/EmailCampaignResponseDto", Dto::new("EmailCampaignResponseDto", EMAIL_CAMPAIGN_RESPONSE_DTO.clone())),
        (
            "email/EmailCampaignSendRequestDto",
            Dto::new("EmailCampaignSendRequestDto", EMAIL_CAMPAIGN_SEND_REQUEST_DTO.clone()),
        ),
        ("email/EmailDraftRequestDto", Dto::new("EmailDraftRequestDto", EMAIL_DRAFT_REQUEST_DTO.clone())),
        ("email/EmailPreviewRequestDto", Dto::new("EmailPreviewRequestDto", EMAIL_PREVIEW_REQUEST_DTO.clone())),
        ("email/EmailPreviewResponseDto", Dto::new("EmailPreviewResponseDto", EMAIL_PREVIEW_RESPONSE_DTO.clone())),
        (
            "email/EmailSuppressionCreateRequestDto",
            Dto::new("EmailSuppressionCreateRequestDto", EMAIL_SUPPRESSION_CREATE_REQUEST_DTO.clone()),
        ),
        (
            "email/EmailSuppressionListQueryDto",
            Dto::new("EmailSuppressionListQueryDto", EMAIL_SUPPRESSION_LIST_QUERY_DTO.clone()),
        ),
        (
            "email/EmailSuppressionListResponseDto",
            Dto::new("EmailSuppressionListResponseDto", EMAIL_SUPPRESSION_LIST_RESPONSE_DTO.clone()),
        ),
        (
            "email/EmailSuppressionResponseDto",
            Dto::new("EmailSuppressionResponseDto", EMAIL_SUPPRESSION_RESPONSE_DTO.clone()),
        ),
        ("email/EmailTestRequestDto", Dto::new("EmailTestRequestDto", EMAIL_TEST_REQUEST_DTO.clone())),
        ("pagination/CursorPaginationDto", Dto::new("CursorPaginationDto", CURSOR_PAGINATION_DTO_VARIANT.clone())),
        (
            "storageOffer/StorageOfferClaimDto",
            Dto::new(
                "StorageOfferClaimDto",
                strict_object([
                    ("discordUserId", SHARED860.clone()),
                    ("roleIds", SHARED861.clone()),
                    ("expectedUserId", uuid()),
                    ("expectedRevision", int().gt(0.0).optional()),
                ]),
            ),
        ),
        ("storageOffer/StorageOfferClaimsDto", Dto::new("StorageOfferClaimsDto", STORAGE_OFFER_CLAIMS_DTO.clone())),
        ("storageOffer/StorageOfferCreateDto", Dto::new("StorageOfferCreateDto", STORAGE_OFFER_CREATE_DTO.clone())),
        ("storageOffer/StorageOfferDto", Dto::new("StorageOfferDto", STORAGE_OFFER_DTO.clone())),
        ("storageOffer/StorageOfferListDto", Dto::new("StorageOfferListDto", STORAGE_OFFER_LIST_DTO.clone())),
        (
            "storageOffer/StorageOfferMemberDto",
            Dto::new(
                "StorageOfferMemberDto",
                strict_object([("discordUserId", SHARED860.clone()), ("roleIds", SHARED861.clone())]),
            ),
        ),
        ("storageOffer/StorageOfferUpdateDto", Dto::new("StorageOfferUpdateDto", STORAGE_OFFER_UPDATE_DTO.clone())),
    ]
});

pub fn dto(name: &str) -> Dto {
    let found = DTOS.iter().find(|(known, _)| *known == name);
    found.unwrap_or_else(|| panic!("no DTO named {name}")).1.clone()
}
