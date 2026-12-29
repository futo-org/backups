use std::sync::LazyLock;

use http_server::openapi::Dto;
use http_server::schema::*;
use js_compat::{JsObject, JsValue};

use super::closures;

pub static ANNOUNCEMENT_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED1.clone()),
        ("title", SHARED2.clone()),
        ("body", SHARED3.clone()),
        ("severity", ANNOUNCEMENT_SEVERITY.clone()),
        ("dismissable", SHARED4.clone()),
        ("link", SHARED5.clone()),
        ("expiresAt", SHARED6.clone()),
    ])
    .id("AnnouncementDto")
});

pub static SHARED1: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED2: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED3: LazyLock<Schema> = LazyLock::new(|| string().describe("Plain text; may contain line breaks"));

pub static ANNOUNCEMENT_SEVERITY: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["info", "success", "warning", "danger"]).id("AnnouncementSeverity"));

pub static SHARED4: LazyLock<Schema> =
    LazyLock::new(|| boolean().describe("Dismissals are remembered locally, keyed by id"));

pub static SHARED5: LazyLock<Schema> = LazyLock::new(|| object([("label", string()), ("url", string())]).nullable());

pub static SHARED6: LazyLock<Schema> = LazyLock::new(string);

pub static ANNOUNCEMENT_LIST_QUERY_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("app", ANNOUNCEMENT_HOST.clone())]).id("AnnouncementListQueryDto"));

pub static ANNOUNCEMENT_HOST: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["immich", "standalone"]).id("AnnouncementHost"));

pub static ANNOUNCEMENT_LIST_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("items", SHARED7.clone())]).id("AnnouncementListResponseDto"));

pub static SHARED7: LazyLock<Schema> = LazyLock::new(|| {
    array(ANNOUNCEMENT_DTO.clone()).describe("Most severe first; empty when FUTO Backups is unreachable")
});

pub static API_KEY_CREATE_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("name", SHARED8.clone())]).id("ApiKeyCreateRequestDto"));

pub static SHARED8: LazyLock<Schema> = LazyLock::new(|| string().trim().min(1.0).max(100.0));

pub static API_KEY_CREATE_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("key", API_KEY_DTO.clone()), ("secret", SHARED14.clone())]).id("ApiKeyCreateResponseDto")
});

pub static API_KEY_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED9.clone()),
        ("name", SHARED10.clone()),
        ("prefix", SHARED11.clone()),
        ("createdAt", SHARED12.clone()),
        ("lastUsedAt", SHARED13.clone()),
    ])
    .id("ApiKeyDto")
});

pub static SHARED9: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED10: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED11: LazyLock<Schema> =
    LazyLock::new(|| string().describe("The first characters of the key, to tell keys apart"));

pub static SHARED12: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED13: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED14: LazyLock<Schema> =
    LazyLock::new(|| string().describe("Shown once; send it as \"Authorization: Bearer <secret>\""));

pub static API_KEY_LIST_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("keys", SHARED15.clone())]).id("ApiKeyListResponseDto"));

pub static SHARED15: LazyLock<Schema> = LazyLock::new(|| array(API_KEY_DTO.clone()));

pub static CREATE_SESSION_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("token", SHARED16.clone())]).id("CreateSessionRequestDto"));

pub static SHARED16: LazyLock<Schema> = LazyLock::new(string);

pub static DEVICE_FLOW_IDENTITY_POLL_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("deviceCode", SHARED17.clone())]).id("DeviceFlowIdentityPollRequestDto"));

pub static SHARED17: LazyLock<Schema> = LazyLock::new(|| string().min(1.0).describe("Device verification code"));

pub static DEVICE_FLOW_POLL_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("status", DEVICE_FLOW_POLL_STATUS.clone()),
        ("accessToken", SHARED18.clone()),
        ("backendId", SHARED20.clone()),
        ("userId", SHARED22.clone()),
        ("reason", SHARED24.clone()),
    ])
    .id("DeviceFlowPollDto")
});

pub static DEVICE_FLOW_POLL_STATUS: LazyLock<Schema> = LazyLock::new(|| {
    enumeration(["PENDING", "SLOW_DOWN", "SUCCESS", "FAILURE"])
        .meta(JsObject::new().with("id", "DeviceFlowPollStatus").with("description", "Poll status"))
});

pub static SHARED18: LazyLock<Schema> = LazyLock::new(|| SHARED19.optional().describe("Device session token"));

pub static SHARED19: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED20: LazyLock<Schema> = LazyLock::new(|| SHARED21.optional().describe("Connected backend ID"));

pub static SHARED21: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED22: LazyLock<Schema> = LazyLock::new(|| SHARED23.optional().describe("Authenticated user ID"));

pub static SHARED23: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED24: LazyLock<Schema> =
    LazyLock::new(|| DEVICE_FLOW_FAILURE_REASON.optional().describe("Failure reason"));

pub static DEVICE_FLOW_FAILURE_REASON: LazyLock<Schema> = LazyLock::new(|| {
    enumeration(["NOT_CONNECTED", "DEVICE_FLOW_FAILED", "WRONG_ACCOUNT", "UNKNOWN"]).id("DeviceFlowFailureReason")
});

pub static DEVICE_FLOW_POLL_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("deviceCode", SHARED17.clone()),
        ("connectionType", SHARED25.clone()),
        ("connectionName", SHARED27.clone()),
    ])
    .id("DeviceFlowPollRequestDto")
});

pub static SHARED25: LazyLock<Schema> = LazyLock::new(|| SHARED26.optional().describe("immich | standalone | restic"));

pub static SHARED26: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED27: LazyLock<Schema> =
    LazyLock::new(|| SHARED28.optional().describe("Instance name, e.g. a hostname"));

pub static SHARED28: LazyLock<Schema> = LazyLock::new(string);

pub static DEVICE_FLOW_START_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("deviceCode", SHARED29.clone()),
        ("userCode", SHARED30.clone()),
        ("verificationUri", SHARED31.clone()),
        ("verificationUriComplete", SHARED32.clone()),
        ("expiresIn", SHARED34.clone()),
        ("interval", SHARED35.clone()),
    ])
    .id("DeviceFlowStartDto")
});

pub static SHARED29: LazyLock<Schema> = LazyLock::new(|| string().describe("Device verification code"));

pub static SHARED30: LazyLock<Schema> = LazyLock::new(|| string().describe("End-user verification code"));

pub static SHARED31: LazyLock<Schema> = LazyLock::new(|| string().describe("End-user verification URI"));

pub static SHARED32: LazyLock<Schema> =
    LazyLock::new(|| SHARED33.optional().describe("Verification URI including the user code"));

pub static SHARED33: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED34: LazyLock<Schema> =
    LazyLock::new(|| number().integer().describe("Seconds until the device code expires"));

pub static SHARED35: LazyLock<Schema> = LazyLock::new(|| SHARED36.optional().describe("Minimum seconds between polls"));

pub static SHARED36: LazyLock<Schema> = LazyLock::new(|| number().integer());

pub static BACKEND_DELETE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("deleteData", SHARED37.clone()),
        ("detachSchedules", SHARED39.clone()),
        ("detachImmichIntegration", SHARED41.clone()),
    ])
    .id("BackendDeleteRequestDto")
});

pub static SHARED37: LazyLock<Schema> = LazyLock::new(|| {
    SHARED38.default(JsValue::from(false)).describe(
        "Also delete the repository data on the backend; by default only \
this server forgets it",
    )
});

pub static SHARED38: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED39: LazyLock<Schema> = LazyLock::new(|| {
    SHARED40.default(JsValue::from(false)).describe(
        "Remove the backend repositories from the backup schedules that \
include them",
    )
});

pub static SHARED40: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED41: LazyLock<Schema> = LazyLock::new(|| {
    SHARED42.default(JsValue::from(false)).describe(
        "Turn off the Immich integration and remove its schedule when \
it backs up to this backend",
    )
});

pub static SHARED42: LazyLock<Schema> = LazyLock::new(boolean);

pub static BACKEND_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED43.clone()),
        ("type", BACKEND_TYPE.clone()),
        ("description", SHARED44.clone()),
        ("isOnline", SHARED45.clone()),
        ("signedOut", SHARED46.clone()),
        ("error", SHARED48.clone()),
        ("email", SHARED49.clone()),
        ("webUrl", SHARED51.clone()),
    ])
    .id("BackendDto")
});

pub static SHARED43: LazyLock<Schema> = LazyLock::new(string);

pub static BACKEND_TYPE: LazyLock<Schema> = LazyLock::new(|| enumeration(["yucca", "local", "s3"]).id("BackendType"));

pub static SHARED44: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED45: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED46: LazyLock<Schema> = LazyLock::new(|| {
    SHARED47.optional().describe(
        "Whether FUTO Backups rejected the stored session, so the account \
must log in again",
    )
});

pub static SHARED47: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED48: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED49: LazyLock<Schema> =
    LazyLock::new(|| SHARED50.optional().describe("Email of the FUTO Backups account this server is linked to"));

pub static SHARED50: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED51: LazyLock<Schema> = LazyLock::new(|| {
    SHARED52.optional().describe(
        "FUTO Backups web app where the linked account is managed, for \
backups not held by this server",
    )
});

pub static SHARED52: LazyLock<Schema> = LazyLock::new(string);

pub static BACKEND_FEATURES_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("features", SHARED53.clone())]).id("BackendFeaturesResponseDto"));

pub static SHARED53: LazyLock<Schema> = LazyLock::new(|| {
    record(SHARED54.clone(), SHARED55.clone()).describe(
        "Feature flags of the connected FUTO Backups account, empty when \
none is connected",
    )
});

pub static SHARED54: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED55: LazyLock<Schema> = LazyLock::new(boolean);

pub static BACKEND_REFERENCES_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("repositories", SHARED56.clone()),
        ("schedules", SHARED59.clone()),
        ("immichIntegration", SHARED60.clone()),
        ("canDeleteData", SHARED61.clone()),
    ])
    .id("BackendReferencesResponseDto")
});

pub static SHARED56: LazyLock<Schema> =
    LazyLock::new(|| array(BACKEND_REFERENCE_DTO.clone()).describe("Repositories this server stores on the backend"));

pub static BACKEND_REFERENCE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("id", SHARED57.clone()), ("name", SHARED58.clone())]).id("BackendReferenceDto"));

pub static SHARED57: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED58: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED59: LazyLock<Schema> = LazyLock::new(|| {
    array(BACKEND_REFERENCE_DTO.clone()).describe(
        "Backup schedules that include one of those repositories, except \
the one the Immich integration manages",
    )
});

pub static SHARED60: LazyLock<Schema> =
    LazyLock::new(|| boolean().describe("Whether the Immich integration backs up to this backend"));

pub static SHARED61: LazyLock<Schema> = LazyLock::new(|| {
    boolean().describe(
        "Whether this server can delete the repository data stored on \
the backend",
    )
});

pub static BACKEND_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("backend", BACKEND_DTO.clone())]).id("BackendResponseDto"));

pub static BACKEND_USAGE_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("billableBytes", SHARED62.clone())]).id("BackendUsageResponseDto"));

pub static SHARED62: LazyLock<Schema> = LazyLock::new(|| {
    int().describe(
        "Billed bytes across every connection of the connected FUTO Backups \
account, 0 when none is connected",
    )
});

pub static BACKENDS_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("backends", SHARED63.clone())]).id("BackendsResponseDto"));

pub static SHARED63: LazyLock<Schema> = LazyLock::new(|| array(BACKEND_DTO.clone()));

pub static CREATE_LOCAL_BACKEND_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("path", SHARED64.clone())]).id("CreateLocalBackendRequestDto"));

pub static SHARED64: LazyLock<Schema> = LazyLock::new(string);

pub static BILLING_CHECKOUT_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("url", SHARED65.clone()), ("payment", SHARED67.clone())]).id("BillingCheckoutDto"));

pub static SHARED65: LazyLock<Schema> =
    LazyLock::new(|| SHARED66.nullable().describe("Where to send the browser to pay on Stripe's page"));

pub static SHARED66: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED67: LazyLock<Schema> =
    LazyLock::new(|| SHARED68.nullable().describe("What the card form needs, for countries paid there"));

pub static SHARED68: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("publishableKey", SHARED69.clone()),
        ("customerSessionClientSecret", SHARED70.clone()),
        ("ipConfirmationUrl", SHARED71.clone()),
    ])
});

pub static SHARED69: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED70: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED71: LazyLock<Schema> = LazyLock::new(|| {
    SHARED72.nullable().describe(
        "POST this URL from client to confirm the client's IP for billing \
purposes",
    )
});

pub static SHARED72: LazyLock<Schema> = LazyLock::new(url);

pub static BILLING_CHECKOUT_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("country", SHARED73.clone())]).id("BillingCheckoutRequestDto"));

pub static SHARED73: LazyLock<Schema> = LazyLock::new(string);

pub static BILLING_COUNTRIES_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("countries", SHARED74.clone())]).id("BillingCountriesDto"));

pub static SHARED74: LazyLock<Schema> = LazyLock::new(|| {
    array(object([
        ("code", string().describe("ISO 3166-1 alpha-2 code checkout accepts")),
        ("supported", boolean().describe("Whether FUTO Backups can take payments from this country")),
        ("route", SHARED75.nullable().describe("Where this country pays, when it can")),
    ]))
});

pub static SHARED75: LazyLock<Schema> = LazyLock::new(|| enumeration(["provider_merchant", "self_managed"]));

pub static BILLING_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("enabled", SHARED76.clone()),
        ("required", SHARED77.clone()),
        ("startsAt", SHARED78.clone()),
        ("started", SHARED80.clone()),
        ("gracePeriodDays", SHARED81.clone()),
        ("retentionDays", SHARED82.clone()),
        ("status", SHARED83.clone()),
        ("route", SHARED84.clone()),
        ("currentPeriodStart", SHARED85.clone()),
        ("currentPeriodEnd", SHARED86.clone()),
        ("cancelAt", SHARED87.clone()),
        ("inactiveReason", SHARED88.clone()),
        ("paymentFailedAt", SHARED89.clone()),
        ("currency", SHARED91.clone()),
        ("minimumCharge", SHARED93.clone()),
        ("estimate", SHARED95.clone()),
        ("statements", SHARED96.clone()),
        ("billableBytes", SHARED109.clone()),
        ("activeBackups", SHARED111.clone()),
        ("payer", SHARED112.clone()),
        ("coveredUntil", SHARED114.clone()),
        ("entitlement", SHARED116.clone()),
        ("storageCredits", SHARED124.clone()),
        ("storageAllowance", SHARED125.clone()),
        ("subscriptionEntitlement", SHARED126.clone()),
    ])
    .id("BillingDto")
});

pub static SHARED76: LazyLock<Schema> = LazyLock::new(|| boolean().describe("Whether FUTO Backups takes payments"));

pub static SHARED77: LazyLock<Schema> =
    LazyLock::new(|| boolean().describe("Whether new backups need an active subscription"));

pub static SHARED78: LazyLock<Schema> =
    LazyLock::new(|| SHARED79.nullable().describe("When usage starts being charged, in UTC"));

pub static SHARED79: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED80: LazyLock<Schema> = LazyLock::new(|| boolean().describe("Whether usage is being charged"));

pub static SHARED81: LazyLock<Schema> =
    LazyLock::new(|| int().describe("How long backups continue after a failed payment"));

pub static SHARED82: LazyLock<Schema> =
    LazyLock::new(|| int().describe("How long data is kept after a subscription ends"));

pub static SHARED83: LazyLock<Schema> = LazyLock::new(|| BILLING_STATUS.nullable());

pub static BILLING_STATUS: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["new", "active", "inactive"]).id("BillingStatus"));

pub static SHARED84: LazyLock<Schema> = LazyLock::new(|| BILLING_ROUTE.nullable());

pub static BILLING_ROUTE: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["provider_merchant", "self_managed"]).id("BillingRoute"));

pub static SHARED85: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED86: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED87: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED88: LazyLock<Schema> =
    LazyLock::new(|| BILLING_INACTIVE_REASON.nullable().describe("Why the subscription is inactive, when it is"));

pub static BILLING_INACTIVE_REASON: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["payment_failed", "cancelled"]).id("BillingInactiveReason"));

pub static SHARED89: LazyLock<Schema> =
    LazyLock::new(|| SHARED90.nullable().describe("When the current payment failure started"));

pub static SHARED90: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED91: LazyLock<Schema> =
    LazyLock::new(|| SHARED92.nullable().describe("Currency of the price and the minimum charge"));

pub static SHARED92: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED93: LazyLock<Schema> =
    LazyLock::new(|| SHARED94.nullable().describe("Minimum required charge, in cents/minor unit."));

pub static SHARED94: LazyLock<Schema> = LazyLock::new(int);

pub static SHARED95: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("megabyteMonths", int()),
        ("carriedOverMegabyteMonths", int().describe("Usage from earlier periods not charged yet")),
        ("amount", int().describe("In the minor unit of the currency, including carried-over usage")),
        ("currency", string()),
    ])
    .nullable()
});

pub static SHARED96: LazyLock<Schema> = LazyLock::new(|| array(BILLING_STATEMENT_DTO.clone()));

pub static BILLING_STATEMENT_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED97.clone()),
        ("status", SHARED98.clone()),
        ("periodStart", SHARED99.clone()),
        ("periodEnd", SHARED100.clone()),
        ("megabyteMonths", SHARED101.clone()),
        ("carriedOverMegabyteMonths", SHARED102.clone()),
        ("carriedForward", SHARED103.clone()),
        ("subtotal", SHARED104.clone()),
        ("tax", SHARED105.clone()),
        ("total", SHARED106.clone()),
        ("currency", SHARED107.clone()),
        ("documentUrl", SHARED108.clone()),
    ])
    .id("BillingStatementDto")
});

pub static SHARED97: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED98: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED99: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED100: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED101: LazyLock<Schema> = LazyLock::new(|| int().describe("Usage in this period"));

pub static SHARED102: LazyLock<Schema> =
    LazyLock::new(|| int().describe("Usage from earlier periods charged in this statement"));

pub static SHARED103: LazyLock<Schema> = LazyLock::new(|| {
    boolean().describe(
        "Whether this period was not charged and its usage carried to \
a later period",
    )
});

pub static SHARED104: LazyLock<Schema> = LazyLock::new(int);

pub static SHARED105: LazyLock<Schema> = LazyLock::new(int);

pub static SHARED106: LazyLock<Schema> = LazyLock::new(int);

pub static SHARED107: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED108: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED109: LazyLock<Schema> =
    LazyLock::new(|| SHARED110.optional().describe("Current billable storage in bytes, including the family."));

pub static SHARED110: LazyLock<Schema> = LazyLock::new(int);

pub static SHARED111: LazyLock<Schema> = LazyLock::new(|| {
    int().describe(
        "Backups this account pays for, or must pay for to keep. 0 when \
someone else pays.",
    )
});

pub static SHARED112: LazyLock<Schema> =
    LazyLock::new(|| SHARED113.nullable().describe("The family's owner, when someone else pays for this account"));

pub static SHARED113: LazyLock<Schema> = LazyLock::new(|| object([("name", string()), ("backupsAllowed", boolean())]));

pub static SHARED114: LazyLock<Schema> = LazyLock::new(|| {
    SHARED115.nullable().describe(
        "When the family this account left today stops paying for its \
backups",
    )
});

pub static SHARED115: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED116: LazyLock<Schema> =
    LazyLock::new(|| SHARED117.nullable().describe("Free storage covering all current usage without a subscription."));

pub static SHARED117: LazyLock<Schema> = LazyLock::new(|| {
    object([("freeGigabytes", SHARED118.clone()), ("overQuota", SHARED120.clone()), ("endsAt", SHARED122.clone())])
});

pub static SHARED118: LazyLock<Schema> = LazyLock::new(|| {
    SHARED119.optional().describe("Free decimal GB shared by the family. Omitted for unlimited storage.")
});

pub static SHARED119: LazyLock<Schema> = LazyLock::new(|| int().gt(0.0));

pub static SHARED120: LazyLock<Schema> =
    LazyLock::new(|| SHARED121.optional().describe("Whether current billable storage exceeds the allowance."));

pub static SHARED121: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED122: LazyLock<Schema> =
    LazyLock::new(|| SHARED123.nullable().describe("When storage stops being free. Null when it never does."));

pub static SHARED123: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED124: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("available", int()),
        ("covered", int()),
        ("periodEnd", string().nullable()),
        ("minimum", int()),
        ("access", boolean()),
        (
            "history",
            array(object([
                ("id", uuid()),
                ("source", enumeration(["staff", "offer", "purchase"])),
                ("createdAt", string()),
                ("endsAt", string().nullable()),
                ("revokedAt", string().nullable()),
                ("amount", int()),
                ("spent", int()),
                ("available", int()),
            ])),
        ),
    ])
    .optional()
});

pub static SHARED125: LazyLock<Schema> = LazyLock::new(|| {
    SHARED117.optional().describe(
        "Limited storage available without a subscription, including when \
over quota.",
    )
});

pub static SHARED126: LazyLock<Schema> = LazyLock::new(|| {
    SHARED127.optional().describe(
        "Larger allowance available with a subscription. Replaces the \
subscription-free allowance.",
    )
});

pub static SHARED127: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("freeGigabytes", SHARED118.clone()),
        ("overQuota", SHARED120.clone()),
        ("endsAt", SHARED122.clone()),
        ("active", boolean().describe("Whether the payer has an active subscription.")),
        (
            "keepMinimum",
            SHARED128.optional().describe(
                "This allowance is additional to the base plan, whose minimum \
still applies.",
            ),
        ),
        (
            "minimumWaivedGigabytes",
            SHARED129.optional().describe("Storage covered by a separate grant that also waives the minimum."),
        ),
        ("minimumWaivedUntil", SHARED130.optional().describe("When the separate base price waiver ends.")),
    ])
});

pub static SHARED128: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED129: LazyLock<Schema> = LazyLock::new(|| int().gt(0.0));

pub static SHARED130: LazyLock<Schema> = LazyLock::new(string);

pub static BILLING_PAYMENT_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("status", BILLING_PAYMENT_STATUS.clone()),
        ("subscription", SHARED131.clone()),
        ("clientSecret", SHARED132.clone()),
    ])
    .id("BillingPaymentDto")
});

pub static BILLING_PAYMENT_STATUS: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["active", "requires_action"]).id("BillingPaymentStatus"));

pub static SHARED131: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED132: LazyLock<Schema> =
    LazyLock::new(|| SHARED133.nullable().describe("For the bank check the browser must show, when one is needed"));

pub static SHARED133: LazyLock<Schema> = LazyLock::new(string);

pub static BILLING_PAYMENT_FINISH_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("subscription", SHARED134.clone())]).id("BillingPaymentFinishRequestDto"));

pub static SHARED134: LazyLock<Schema> =
    LazyLock::new(|| string().describe("The subscription whose bank check just finished"));

pub static BILLING_PAYMENT_METHOD_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("url", SHARED135.clone()), ("form", SHARED137.clone())]).id("BillingPaymentMethodDto"));

pub static SHARED135: LazyLock<Schema> =
    LazyLock::new(|| SHARED136.nullable().describe("Where to send the browser to change the card on Stripe's page"));

pub static SHARED136: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED137: LazyLock<Schema> =
    LazyLock::new(|| SHARED138.nullable().describe("What the card form needs, for subscriptions paid there"));

pub static SHARED138: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("publishableKey", SHARED69.clone()),
        ("customerSessionClientSecret", SHARED70.clone()),
        ("ipConfirmationUrl", SHARED71.clone()),
        ("country", string()),
    ])
});

pub static BILLING_PAYMENT_METHOD_FINISH_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("setupIntent", SHARED139.clone())]).id("BillingPaymentMethodFinishRequestDto"));

pub static SHARED139: LazyLock<Schema> =
    LazyLock::new(|| string().describe("The card setup whose bank check just finished"));

pub static BILLING_PAYMENT_METHOD_REPLACE_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("confirmationToken", SHARED140.clone())]).id("BillingPaymentMethodReplaceRequestDto"));

pub static SHARED140: LazyLock<Schema> =
    LazyLock::new(|| string().describe("The ConfirmationToken the card form made"));

pub static BILLING_PAYMENT_METHOD_RESULT_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("status", BILLING_PAYMENT_METHOD_STATUS.clone()),
        ("setupIntent", SHARED141.clone()),
        ("clientSecret", SHARED142.clone()),
    ])
    .id("BillingPaymentMethodResultDto")
});

pub static BILLING_PAYMENT_METHOD_STATUS: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["replaced", "requires_action"]).id("BillingPaymentMethodStatus"));

pub static SHARED141: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED142: LazyLock<Schema> =
    LazyLock::new(|| SHARED143.nullable().describe("For the bank check the browser must show, when one is needed"));

pub static SHARED143: LazyLock<Schema> = LazyLock::new(string);

pub static BILLING_PAYMENT_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("country", SHARED144.clone()), ("confirmationToken", SHARED145.clone())]).id("BillingPaymentRequestDto")
});

pub static SHARED144: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED145: LazyLock<Schema> =
    LazyLock::new(|| string().describe("The ConfirmationToken the card form made"));

pub static BILLING_PRICING_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("pricePerTerabyteMonth", SHARED146.clone()),
        ("currency", SHARED148.clone()),
        ("minimumMegabyteMonths", SHARED150.clone()),
        ("minimumMegabyteMonthsCharge", SHARED151.clone()),
        ("startsAt", SHARED153.clone()),
        ("webUrl", SHARED155.clone()),
    ])
    .id("BillingPricingDto")
});

pub static SHARED146: LazyLock<Schema> = LazyLock::new(|| {
    SHARED147.nullable().describe(
        "Price per terabyte-month for new subscriptions, in cents/minor \
unit. Null when it cannot be read.",
    )
});

pub static SHARED147: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED148: LazyLock<Schema> = LazyLock::new(|| SHARED149.nullable().describe("Currency of the price"));

pub static SHARED149: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED150: LazyLock<Schema> =
    LazyLock::new(|| int().describe("The least usage a period with any usage is charged for"));

pub static SHARED151: LazyLock<Schema> = LazyLock::new(|| {
    SHARED152.nullable().describe(
        "What the least usage costs, in cents/minor unit. Null charges \
it at the price.",
    )
});

pub static SHARED152: LazyLock<Schema> = LazyLock::new(int);

pub static SHARED153: LazyLock<Schema> =
    LazyLock::new(|| SHARED154.nullable().describe("When usage starts being charged, in UTC"));

pub static SHARED154: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED155: LazyLock<Schema> =
    LazyLock::new(|| string().describe("The FUTO Backups web app, where the full pricing is published"));

pub static BANDWIDTH_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("bytesPerSec", SHARED156.clone()), ("quietHours", SHARED157.clone())]).id("BandwidthDto")
});

pub static SHARED156: LazyLock<Schema> = LazyLock::new(|| number().integer().min(0.0));

pub static SHARED157: LazyLock<Schema> = LazyLock::new(|| {
    string()
        .regex(r#"^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$"#, "")
        .error("Invalid quiet hours, expected HH:MM-HH:MM")
        .optional()
});

pub static CONFIG_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("bandwidth", BANDWIDTH_DTO.clone()), ("connections", CONNECTIONS_DTO.clone())]).id("ConfigResponseDto")
});

pub static CONNECTIONS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("override", SHARED158.clone()),
        ("placements", SHARED161.clone()),
        ("min", SHARED166.clone()),
        ("max", SHARED167.clone()),
    ])
    .id("ConnectionsDto")
});

pub static SHARED158: LazyLock<Schema> = LazyLock::new(|| SHARED159.describe("Stored override, null when automatic"));

pub static SHARED159: LazyLock<Schema> = LazyLock::new(|| SHARED160.nullable());

pub static SHARED160: LazyLock<Schema> = LazyLock::new(|| number().integer().min(1.0).max(128.0));

pub static SHARED161: LazyLock<Schema> = LazyLock::new(|| {
    array(CONNECTIONS_PLACEMENT_DTO.clone()).describe(
        "Resolution for each distinct placement of the local repositories, \
or the global one without any",
    )
});

pub static CONNECTIONS_PLACEMENT_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("siteCode", SHARED162.clone()),
        ("storageClusterCode", SHARED163.clone()),
        ("automatic", SHARED164.clone()),
        ("effective", SHARED165.clone()),
        ("source", CONNECTIONS_SOURCE.clone()),
    ])
    .id("ConnectionsPlacementDto")
});

pub static SHARED162: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED163: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED164: LazyLock<Schema> =
    LazyLock::new(|| number().integer().min(1.0).describe("Connections used here when no override is set"));

pub static SHARED165: LazyLock<Schema> =
    LazyLock::new(|| number().integer().min(1.0).describe("Connections the next restic run here will use"));

pub static CONNECTIONS_SOURCE: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["override", "well-known", "cores"]).id("ConnectionsSource"));

pub static SHARED166: LazyLock<Schema> = LazyLock::new(|| number().integer());

pub static SHARED167: LazyLock<Schema> = LazyLock::new(|| number().integer());

pub static CONFIG_UPDATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("bandwidth", SHARED168.clone()), ("connections", SHARED169.clone())]).id("ConfigUpdateRequestDto")
});

pub static SHARED168: LazyLock<Schema> = LazyLock::new(|| BANDWIDTH_DTO.optional());

pub static SHARED169: LazyLock<Schema> = LazyLock::new(|| {
    SHARED159.optional().describe("Restic REST connections override, null to resolve it automatically")
});

pub static FILESYSTEM_LISTING_ITEM_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("path", SHARED170.clone()), ("isDirectory", SHARED171.clone())]).id("FilesystemListingItemDto")
});

pub static SHARED170: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED171: LazyLock<Schema> = LazyLock::new(boolean);

pub static FILESYSTEM_LISTING_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("path", SHARED172.clone())]).id("FilesystemListingRequestDto"));

pub static SHARED172: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static FILESYSTEM_LISTING_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("parent", SHARED173.clone()), ("path", SHARED174.clone()), ("items", SHARED175.clone())])
        .id("FilesystemListingResponseDto")
});

pub static SHARED173: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED174: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED175: LazyLock<Schema> = LazyLock::new(|| array(FILESYSTEM_LISTING_ITEM_DTO.clone()));

pub static CONFIGURE_IMMICH_DATABASE_DUMP_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("enabled", SHARED176.clone()), ("keepLastAmount", SHARED178.clone())])
        .id("ConfigureImmichDatabaseDumpRequestDto")
});

pub static SHARED176: LazyLock<Schema> = LazyLock::new(|| SHARED177.optional());

pub static SHARED177: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED178: LazyLock<Schema> = LazyLock::new(|| SHARED179.optional());

pub static SHARED179: LazyLock<Schema> = LazyLock::new(|| int().min(1.0));

pub static CONFIGURE_IMMICH_INTEGRATION_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("name", SHARED180.clone()),
        ("worm", SHARED181.clone()),
        ("cron", SHARED182.clone()),
        ("dataFolders", SHARED183.clone()),
        ("backupConfiguration", SHARED184.clone()),
        ("libraries", SHARED185.clone()),
        ("retentionPolicy", SHARED187.clone()),
        ("paused", SHARED195.clone()),
        ("repositoryId", SHARED196.clone()),
    ])
    .id("ConfigureImmichIntegrationRequestDto")
});

pub static SHARED180: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED181: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED182: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED183: LazyLock<Schema> = LazyLock::new(|| array(string()));

pub static SHARED184: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED185: LazyLock<Schema> = LazyLock::new(|| {
    array(SHARED186.clone()).describe(
        "IDs of the external libraries to back up. Use [\"all\"] to back \
up every library, including ones added later.",
    )
});

pub static SHARED186: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED187: LazyLock<Schema> = LazyLock::new(|| RETENTION_POLICY_DTO.nullable().optional());

pub static RETENTION_POLICY_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("keepLast", SHARED188.clone()),
        ("keepWithin", SHARED189.clone()),
        ("keepWithinHourly", SHARED190.clone()),
        ("keepWithinDaily", SHARED191.clone()),
        ("keepWithinWeekly", SHARED192.clone()),
        ("keepWithinMonthly", SHARED193.clone()),
        ("keepWithinYearly", SHARED194.clone()),
    ])
    .id("RetentionPolicyDto")
});

pub static SHARED188: LazyLock<Schema> = LazyLock::new(|| int().optional());

pub static SHARED189: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED190: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED191: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED192: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED193: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED194: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED195: LazyLock<Schema> = LazyLock::new(|| boolean().optional());

pub static SHARED196: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static CONFIGURE_IMMICH_INTEGRATION_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("repositoryId", SHARED197.clone())]).id("ConfigureImmichIntegrationResponseDto"));

pub static SHARED197: LazyLock<Schema> = LazyLock::new(string);

pub static IMMICH_BACKUP_STATUS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("integration", SHARED198.clone()),
        ("repository", SHARED203.clone()),
        ("backend", SHARED250.clone()),
        ("schedule", SHARED251.clone()),
        ("latestBackupJob", SHARED259.clone()),
        ("databaseDump", SHARED280.clone()),
        ("databaseDumpWarningIgnored", SHARED281.clone()),
        ("databaseDumpWarningEnabled", SHARED282.clone()),
        ("resticAvailable", SHARED283.clone()),
    ])
    .id("ImmichBackupStatusDto")
});

pub static SHARED198: LazyLock<Schema> = LazyLock::new(|| IMMICH_INTEGRATION_DTO.optional());

pub static IMMICH_INTEGRATION_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED199.clone()),
        ("scheduleId", SHARED200.clone()),
        ("configuration", IMMICH_INTEGRATION_CONFIGURATION_DTO.clone()),
    ])
    .id("ImmichIntegrationDto")
});

pub static SHARED199: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED200: LazyLock<Schema> = LazyLock::new(string);

pub static IMMICH_INTEGRATION_CONFIGURATION_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("dataFolders", SHARED201.clone()),
        ("backupConfiguration", SHARED202.clone()),
        ("libraries", SHARED185.clone()),
    ])
    .id("ImmichIntegrationConfigurationDto")
});

pub static SHARED201: LazyLock<Schema> = LazyLock::new(|| array(string()));

pub static SHARED202: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED203: LazyLock<Schema> = LazyLock::new(|| LOCAL_REPOSITORY_DTO.optional());

pub static LOCAL_REPOSITORY_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED204.clone()),
        ("worm", SHARED205.clone()),
        ("name", SHARED206.clone()),
        ("siteCode", SHARED207.clone()),
        ("storageClusterCode", SHARED208.clone()),
        ("connectionType", SHARED209.clone()),
        ("metrics", REPOSITORY_METRICS_DTO.clone()),
        ("meter", SHARED216.clone()),
        ("backends", SHARED220.clone()),
        ("configuration", SHARED224.clone()),
        ("backupState", SHARED232.clone()),
    ])
    .id("LocalRepositoryDto")
});

pub static SHARED204: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED205: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED206: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED207: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED208: LazyLock<Schema> = LazyLock::new(|| string().nullable());

pub static SHARED209: LazyLock<Schema> =
    LazyLock::new(|| SHARED210.optional().describe("Type of the connection that owns the repository on FUTO Backups"));

pub static SHARED210: LazyLock<Schema> = LazyLock::new(string);

pub static REPOSITORY_METRICS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("lastStarted", SHARED211.clone()),
        ("lastBackup", SHARED212.clone()),
        ("lastBackupStatus", SHARED213.clone()),
        ("lastBackupDuration", SHARED214.clone()),
        ("sizeBytes", SHARED215.clone()),
    ])
    .id("RepositoryMetricsDto")
});

pub static SHARED211: LazyLock<Schema> = LazyLock::new(|| string().nullable().optional());

pub static SHARED212: LazyLock<Schema> = LazyLock::new(|| string().nullable().optional());

pub static SHARED213: LazyLock<Schema> = LazyLock::new(|| BACKUP_STATUS.nullable().optional());

pub static BACKUP_STATUS: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["incomplete", "complete", "warn", "failed", "cancelled"]).id("BackupStatus"));

pub static SHARED214: LazyLock<Schema> = LazyLock::new(|| int().nullable().optional());

pub static SHARED215: LazyLock<Schema> = LazyLock::new(int);

pub static SHARED216: LazyLock<Schema> = LazyLock::new(|| REPOSITORY_METER_DTO.optional());

pub static REPOSITORY_METER_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("sizeBytes", SHARED217.clone()), ("objectCount", SHARED218.clone()), ("lastUpdated", SHARED219.clone())])
        .id("RepositoryMeterDto")
});

pub static SHARED217: LazyLock<Schema> = LazyLock::new(int);

pub static SHARED218: LazyLock<Schema> = LazyLock::new(int);

pub static SHARED219: LazyLock<Schema> = LazyLock::new(|| string().nullable().optional());

pub static SHARED220: LazyLock<Schema> = LazyLock::new(|| REPOSITORY_BACKENDS_DTO.optional());

pub static REPOSITORY_BACKENDS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("primary", REPOSITORY_BACKEND_DTO.clone()), ("secondary", SHARED223.clone())]).id("RepositoryBackendsDto")
});

pub static REPOSITORY_BACKEND_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("id", SHARED221.clone()), ("type", BACKEND_TYPE.clone()), ("online", SHARED222.clone())])
        .id("RepositoryBackendDto")
});

pub static SHARED221: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED222: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED223: LazyLock<Schema> = LazyLock::new(|| array(REPOSITORY_BACKEND_DTO.clone()));

pub static SHARED224: LazyLock<Schema> = LazyLock::new(|| REPOSITORY_CONFIGURATION_DTO.optional());

pub static REPOSITORY_CONFIGURATION_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("paths", SHARED225.clone()),
        ("excludePaths", SHARED226.clone()),
        ("excludePatterns", SHARED228.clone()),
        ("retentionPolicy", SHARED230.clone()),
        ("restoreOnly", SHARED231.clone()),
    ])
    .id("RepositoryConfigurationDto")
});

pub static SHARED225: LazyLock<Schema> = LazyLock::new(|| array(string()));

pub static SHARED226: LazyLock<Schema> =
    LazyLock::new(|| SHARED227.optional().describe("Files and folders left out of the backup"));

pub static SHARED227: LazyLock<Schema> = LazyLock::new(|| array(string()));

pub static SHARED228: LazyLock<Schema> = LazyLock::new(|| {
    SHARED229.optional().describe(
        "Glob patterns matched against absolute paths; a bare name matches \
at any depth",
    )
});

pub static SHARED229: LazyLock<Schema> = LazyLock::new(|| array(string()));

pub static SHARED230: LazyLock<Schema> = LazyLock::new(|| RETENTION_POLICY_DTO.nullable().optional());

pub static SHARED231: LazyLock<Schema> = LazyLock::new(|| {
    boolean().describe(
        "Whether this server only restores from the repository and never \
backs up to it",
    )
});

pub static SHARED232: LazyLock<Schema> = LazyLock::new(|| REPOSITORY_BACKUP_STATE_DTO.optional());

pub static REPOSITORY_BACKUP_STATE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("state", BACKUP_STATE_KIND.clone()),
        ("jobId", SHARED233.clone()),
        ("since", SHARED235.clone()),
        ("progress", SHARED237.clone()),
        ("last", SHARED246.clone()),
    ])
    .id("RepositoryBackupStateDto")
});

pub static BACKUP_STATE_KIND: LazyLock<Schema> = LazyLock::new(|| {
    enumeration(["running", "queued", "incomplete", "complete", "warn", "failed", "cancelled", "never"])
        .id("BackupStateKind")
});

pub static SHARED233: LazyLock<Schema> =
    LazyLock::new(|| SHARED234.optional().describe("The queued or running backup job"));

pub static SHARED234: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED235: LazyLock<Schema> =
    LazyLock::new(|| SHARED236.optional().describe("When the queued or running backup job was queued or started"));

pub static SHARED236: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED237: LazyLock<Schema> = LazyLock::new(|| JOB_PROGRESS_DTO.optional());

pub static JOB_PROGRESS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("percentDone", SHARED238.clone()),
        ("scanning", SHARED239.clone()),
        ("estimatedEndAt", SHARED240.clone()),
        ("bytesDone", SHARED241.clone()),
        ("totalBytes", SHARED242.clone()),
        ("bytesPerSecond", SHARED243.clone()),
        ("currentFiles", SHARED245.clone()),
    ])
    .id("JobProgressDto")
});

pub static SHARED238: LazyLock<Schema> = LazyLock::new(|| number().meta(JsObject::new().with("format", "double")));

pub static SHARED239: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED240: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED241: LazyLock<Schema> = LazyLock::new(|| int().optional());

pub static SHARED242: LazyLock<Schema> = LazyLock::new(|| int().optional());

pub static SHARED243: LazyLock<Schema> =
    LazyLock::new(|| SHARED244.optional().meta(JsObject::new().with("format", "double")));

pub static SHARED244: LazyLock<Schema> = LazyLock::new(number);

pub static SHARED245: LazyLock<Schema> = LazyLock::new(|| array(string()));

pub static SHARED246: LazyLock<Schema> = LazyLock::new(|| {
    BACKUP_RUN_DTO.optional().describe("The most recent finished backup, also while another one runs")
});

pub static BACKUP_RUN_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("jobId", SHARED247.clone()),
        ("status", BACKUP_STATUS.clone()),
        ("at", SHARED248.clone()),
        ("duration", SHARED249.clone()),
    ])
    .id("BackupRunDto")
});

pub static SHARED247: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED248: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED249: LazyLock<Schema> = LazyLock::new(|| int().optional());

pub static SHARED250: LazyLock<Schema> = LazyLock::new(|| BACKEND_DTO.optional());

pub static SHARED251: LazyLock<Schema> = LazyLock::new(|| SCHEDULE_DTO.optional());

pub static SCHEDULE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED252.clone()),
        ("name", SHARED253.clone()),
        ("paused", SHARED254.clone()),
        ("cron", SHARED255.clone()),
        ("repositories", SHARED256.clone()),
        ("lastRun", SHARED257.clone()),
        ("lastFinished", SHARED258.clone()),
    ])
    .id("ScheduleDto")
});

pub static SHARED252: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED253: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED254: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED255: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED256: LazyLock<Schema> = LazyLock::new(|| array(string()));

pub static SHARED257: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED258: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED259: LazyLock<Schema> = LazyLock::new(|| JOB_DTO.optional());

pub static JOB_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED260.clone()),
        ("name", YUCCA_JOB_NAME.clone()),
        ("repositoryId", SHARED261.clone()),
        ("status", YUCCA_JOB_STATUS.clone()),
        ("queuedAt", SHARED262.clone()),
        ("start", SHARED263.clone()),
        ("end", SHARED264.clone()),
        ("progress", SHARED265.clone()),
        ("outcome", SHARED266.clone()),
        ("resumed", SHARED278.clone()),
    ])
    .id("JobDto")
});

pub static SHARED260: LazyLock<Schema> = LazyLock::new(string);

pub static YUCCA_JOB_NAME: LazyLock<Schema> = LazyLock::new(|| {
    enumeration([
        "repository-backup",
        "repository-prune",
        "repository-restore",
        "repository-restore-from-point",
        "repository-snapshot-forget",
        "repository-sync-metrics",
    ])
    .id("YuccaJobName")
});

pub static SHARED261: LazyLock<Schema> = LazyLock::new(string);

pub static YUCCA_JOB_STATUS: LazyLock<Schema> = LazyLock::new(|| {
    enumeration(["queued", "running", "complete", "warn", "failed", "cancelled", "incomplete"]).id("YuccaJobStatus")
});

pub static SHARED262: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED263: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED264: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED265: LazyLock<Schema> = LazyLock::new(|| JOB_PROGRESS_DTO.optional());

pub static SHARED266: LazyLock<Schema> = LazyLock::new(|| JOB_OUTCOME_DTO.optional());

pub static JOB_OUTCOME_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("errors", SHARED267.clone()),
        ("unreadable", SHARED268.clone()),
        ("summary", SHARED272.clone()),
        ("support", JOB_SUPPORT_DTO.clone()),
    ])
    .id("JobOutcomeDto")
});

pub static SHARED267: LazyLock<Schema> = LazyLock::new(|| array(string()));

pub static SHARED268: LazyLock<Schema> =
    LazyLock::new(|| SHARED269.optional().describe("Files and folders a backup could not read, each listed once"));

pub static SHARED269: LazyLock<Schema> = LazyLock::new(|| array(JOB_UNREADABLE_PATH_DTO.clone()));

pub static JOB_UNREADABLE_PATH_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("path", SHARED270.clone()), ("message", SHARED271.clone())]).id("JobUnreadablePathDto"));

pub static SHARED270: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED271: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED272: LazyLock<Schema> = LazyLock::new(|| JOB_SUMMARY_DTO.optional());

pub static JOB_SUMMARY_DTO: LazyLock<Schema> = LazyLock::new(|| {
    discriminated_union("type", [SHARED273.clone(), SHARED274.clone(), SHARED275.clone()]).id("JobSummaryDto")
});

pub static SHARED273: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("type", literal(JsValue::from("backup"))),
        ("filesNew", int()),
        ("filesChanged", int()),
        ("totalFilesProcessed", int()),
        ("totalBytesProcessed", int()),
        ("dataAdded", int().optional()),
        ("snapshotId", string().optional()),
    ])
});

pub static SHARED274: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("type", literal(JsValue::from("restore"))),
        ("filesRestored", int()),
        ("filesSkipped", int()),
        ("bytesRestored", int()),
    ])
});

pub static SHARED275: LazyLock<Schema> =
    LazyLock::new(|| object([("type", literal(JsValue::from("prune"))), ("kept", int()), ("removed", int())]));

pub static JOB_SUPPORT_DTO: LazyLock<Schema> = LazyLock::new(|| SHARED276.optional().id("JobSupportDto"));

pub static SHARED276: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("sessionId", SHARED277.optional().describe("Support code to share with FUTO when the logs were streamed")),
        ("droppedLines", int().describe("Log lines that could not be streamed in time")),
        ("localDroppedLines", int().describe("Log lines that could not be written to the local support log")),
    ])
});

pub static SHARED277: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED278: LazyLock<Schema> = LazyLock::new(|| {
    SHARED279.optional().describe(
        "Queued automatically to resume a backup that was interrupted \
by a restart or crash",
    )
});

pub static SHARED279: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED280: LazyLock<Schema> = LazyLock::new(|| IMMICH_DATABASE_DUMP_CONFIG_DTO.optional());

pub static IMMICH_DATABASE_DUMP_CONFIG_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("enabled", SHARED177.clone()), ("keepLastAmount", SHARED179.clone())]).id("ImmichDatabaseDumpConfigDto")
});

pub static SHARED281: LazyLock<Schema> = LazyLock::new(|| boolean().optional());

pub static SHARED282: LazyLock<Schema> = LazyLock::new(|| boolean().optional());

pub static SHARED283: LazyLock<Schema> = LazyLock::new(boolean);

pub static IMMICH_LIBRARY_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED284.clone()),
        ("name", SHARED285.clone()),
        ("importPaths", SHARED286.clone()),
        ("exclusionPatterns", SHARED287.clone()),
    ])
    .id("ImmichLibraryDto")
});

pub static SHARED284: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED285: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED286: LazyLock<Schema> = LazyLock::new(|| array(string()));

pub static SHARED287: LazyLock<Schema> = LazyLock::new(|| array(string()));

pub static IMMICH_ROLLBACK_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("repositoryId", SHARED288.clone()),
        ("snapshotId", SHARED289.clone()),
        ("backupFileName", SHARED290.clone()),
    ])
    .id("ImmichRollbackRequestDto")
});

pub static SHARED288: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED289: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED290: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static IMMICH_STATE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("dataPath", SHARED291.clone()), ("dataFolders", SHARED292.clone()), ("libraries", SHARED293.clone())])
        .id("ImmichStateDto")
});

pub static SHARED291: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED292: LazyLock<Schema> = LazyLock::new(|| array(string()));

pub static SHARED293: LazyLock<Schema> = LazyLock::new(|| array(IMMICH_LIBRARY_DTO.clone()));

pub static INTEGRATIONS_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("immichState", SHARED294.clone()), ("immichIntegration", SHARED295.clone())]).id("IntegrationsResponseDto")
});

pub static SHARED294: LazyLock<Schema> = LazyLock::new(|| IMMICH_STATE_DTO.optional());

pub static SHARED295: LazyLock<Schema> = LazyLock::new(|| IMMICH_INTEGRATION_DTO.optional());

pub static JOB_LIST_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("repositoryId", SHARED296.clone())]).id("JobListRequestDto"));

pub static SHARED296: LazyLock<Schema> = LazyLock::new(string);

pub static JOB_LIST_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("jobs", SHARED297.clone())]).id("JobListResponseDto"));

pub static SHARED297: LazyLock<Schema> = LazyLock::new(|| array(JOB_DTO.clone()));

pub static CONTINUE_AFTER_RESTORE_RESPONSE: LazyLock<Schema> =
    LazyLock::new(|| object([("databaseRestored", SHARED298.clone())]).id("ContinueAfterRestoreResponse"));

pub static SHARED298: LazyLock<Schema> = LazyLock::new(boolean);

pub static CURRENT_RECOVERY_KEY_RESPONSE: LazyLock<Schema> =
    LazyLock::new(|| object([("recoveryKey", SHARED299.clone())]).id("CurrentRecoveryKeyResponse"));

pub static SHARED299: LazyLock<Schema> = LazyLock::new(string);

pub static IMPORT_RECOVERY_KEY_REQUEST: LazyLock<Schema> =
    LazyLock::new(|| object([("recoveryKey", SHARED300.clone())]).id("ImportRecoveryKeyRequest"));

pub static SHARED300: LazyLock<Schema> = LazyLock::new(string);

pub static ONBOARDING_STATUS_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("status", BOOTSTRAP_STATUS.clone()),
        ("error", SHARED301.clone()),
        ("hasTelemetry", TELEMETRY_LEVEL.clone()),
        ("requiresAuthentication", SHARED302.clone()),
        ("isAuthenticated", SHARED303.clone()),
        ("hasOnboardedKey", SHARED304.clone()),
        ("hasBackend", SHARED305.clone()),
        ("hasBackup", SHARED306.clone()),
        ("hasSchedule", SHARED307.clone()),
        ("hasSkippedExtraConfig", SHARED308.clone()),
        ("restoreJobId", SHARED309.clone()),
    ])
    .id("OnboardingStatusResponseDto")
});

pub static BOOTSTRAP_STATUS: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["not-ready", "ready", "error"]).id("BootstrapStatus"));

pub static SHARED301: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static TELEMETRY_LEVEL: LazyLock<Schema> = LazyLock::new(|| enumeration(["full", "none"]).id("TelemetryLevel"));

pub static SHARED302: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED303: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED304: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED305: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED306: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED307: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED308: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED309: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static GET_SNAPSHOT_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("snapshot", SNAPSHOT_DTO.clone())]).id("GetSnapshotResponseDto"));

pub static SNAPSHOT_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED310.clone()),
        ("time", SHARED311.clone()),
        ("paths", SHARED312.clone()),
        ("tags", SHARED313.clone()),
        ("summary", SHARED314.clone()),
    ])
    .id("SnapshotDto")
});

pub static SHARED310: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED311: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED312: LazyLock<Schema> = LazyLock::new(|| array(string()));

pub static SHARED313: LazyLock<Schema> = LazyLock::new(|| array(string()).optional());

pub static SHARED314: LazyLock<Schema> = LazyLock::new(|| SNAPSHOT_SUMMARY_DTO.optional());

pub static SNAPSHOT_SUMMARY_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("filesNew", SHARED315.clone()),
        ("filesChanged", SHARED316.clone()),
        ("filesUnmodified", SHARED317.clone()),
        ("totalFiles", SHARED318.clone()),
        ("totalBytes", SHARED319.clone()),
        ("dataAdded", SHARED320.clone()),
    ])
    .id("SnapshotSummaryDto")
});

pub static SHARED315: LazyLock<Schema> = LazyLock::new(int);

pub static SHARED316: LazyLock<Schema> = LazyLock::new(int);

pub static SHARED317: LazyLock<Schema> = LazyLock::new(int);

pub static SHARED318: LazyLock<Schema> = LazyLock::new(int);

pub static SHARED319: LazyLock<Schema> = LazyLock::new(int);

pub static SHARED320: LazyLock<Schema> = LazyLock::new(int);

pub static INSPECTED_LOCAL_REPOSITORY_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED204.clone()),
        ("worm", SHARED205.clone()),
        ("name", SHARED206.clone()),
        ("siteCode", SHARED207.clone()),
        ("storageClusterCode", SHARED208.clone()),
        ("connectionType", SHARED209.clone()),
        ("metrics", REPOSITORY_METRICS_DTO.clone()),
        ("meter", SHARED216.clone()),
        ("backends", SHARED220.clone()),
        ("configuration", SHARED224.clone()),
        ("backupState", SHARED232.clone()),
        ("snapshots", SHARED321.clone()),
    ])
    .id("InspectedLocalRepositoryDto")
});

pub static SHARED321: LazyLock<Schema> = LazyLock::new(|| array(SNAPSHOT_DTO.clone()).optional());

pub static JOB_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("jobId", SHARED322.clone())]).id("JobResponseDto"));

pub static SHARED322: LazyLock<Schema> = LazyLock::new(string);

pub static LIST_SNAPSHOTS_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("snapshots", SHARED323.clone())]).id("ListSnapshotsResponseDto"));

pub static SHARED323: LazyLock<Schema> = LazyLock::new(|| array(SNAPSHOT_DTO.clone()));

pub static REPOSITORY_CHECK_IMPORT_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("readable", SHARED324.clone()), ("reason", SHARED325.clone())]).id("RepositoryCheckImportResponseDto")
});

pub static SHARED324: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED325: LazyLock<Schema> = LazyLock::new(|| REPOSITORY_UNREADABLE_REASON.optional());

pub static REPOSITORY_UNREADABLE_REASON: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["wrong-key", "not-a-repository", "unknown"]).id("RepositoryUnreadableReason"));

pub static REPOSITORY_CREATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("name", SHARED326.clone()),
        ("worm", SHARED327.clone()),
        ("site", SHARED328.clone()),
        ("paths", SHARED330.clone()),
        ("excludePaths", SHARED226.clone()),
        ("excludePatterns", SHARED228.clone()),
        ("retentionPolicy", SHARED331.clone()),
    ])
    .id("RepositoryCreateRequestDto")
});

pub static SHARED326: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED327: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED328: LazyLock<Schema> =
    LazyLock::new(|| SHARED329.optional().describe("Internal site code from environment metadata"));

pub static SHARED329: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED330: LazyLock<Schema> = LazyLock::new(|| array(string()).optional());

pub static SHARED331: LazyLock<Schema> = LazyLock::new(|| RETENTION_POLICY_DTO.nullable().optional());

pub static REPOSITORY_CREATE_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("repository", LOCAL_REPOSITORY_DTO.clone())]).id("RepositoryCreateResponseDto"));

pub static REPOSITORY_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED204.clone()),
        ("worm", SHARED205.clone()),
        ("name", SHARED206.clone()),
        ("siteCode", SHARED207.clone()),
        ("storageClusterCode", SHARED208.clone()),
        ("connectionType", SHARED209.clone()),
    ])
    .id("RepositoryDto")
});

pub static REPOSITORY_IMPORT_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| SHARED332.default(JsValue::from(JsObject::new())).id("RepositoryImportRequestDto"));

pub static SHARED332: LazyLock<Schema> = LazyLock::new(|| {
    object([
        (
            "key",
            SHARED333.optional().describe(
                "Key of a repository created elsewhere: the recovery key of the \
FUTO Backups instance that created it, or its restic password. \
Omit for repositories created with the recovery key of this instance.",
            ),
        ),
        ("restoreOnly", SHARED334.optional().describe("Only restore from the repository, never back up to it")),
    ])
});

pub static SHARED333: LazyLock<Schema> = LazyLock::new(|| string().min(1.0));

pub static SHARED334: LazyLock<Schema> = LazyLock::new(boolean);

pub static REPOSITORY_INSPECT_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("repositories", SHARED335.clone())]).id("RepositoryInspectResponseDto"));

pub static SHARED335: LazyLock<Schema> = LazyLock::new(|| array(INSPECTED_LOCAL_REPOSITORY_DTO.clone()));

pub static REPOSITORY_LIST_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("repositories", SHARED336.clone())]).id("RepositoryListResponseDto"));

pub static SHARED336: LazyLock<Schema> = LazyLock::new(|| array(LOCAL_REPOSITORY_DTO.clone()));

pub static REPOSITORY_PRIMARY_BACKEND_RECONFIGURE_REQUEST_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("backendId", SHARED337.clone())]).id("RepositoryPrimaryBackendReconfigureRequestDto"));

pub static SHARED337: LazyLock<Schema> = LazyLock::new(string);

pub static REPOSITORY_SNAPSHOT_RESTORE_FROM_POINT_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("yuccaConfig", SHARED338.clone()), ("include", SHARED339.clone())])
        .id("RepositorySnapshotRestoreFromPointRequestDto")
});

pub static SHARED338: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED339: LazyLock<Schema> = LazyLock::new(|| array(string()).optional());

pub static REPOSITORY_SNAPSHOT_RESTORE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("target", SHARED340.clone()), ("include", SHARED341.clone())]).id("RepositorySnapshotRestoreRequestDto")
});

pub static SHARED340: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED341: LazyLock<Schema> = LazyLock::new(|| array(string()).optional());

pub static REPOSITORY_SYNC_DELETION_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("deleted", SHARED342.clone())]).id("RepositorySyncDeletionResponseDto"));

pub static SHARED342: LazyLock<Schema> = LazyLock::new(|| {
    boolean().describe(
        "Whether the repository was deleted remotely and removed from \
this server",
    )
});

pub static REPOSITORY_UPDATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("name", SHARED343.clone()),
        ("worm", SHARED344.clone()),
        ("paths", SHARED345.clone()),
        ("excludePaths", SHARED226.clone()),
        ("excludePatterns", SHARED228.clone()),
        ("retentionPolicy", SHARED346.clone()),
        ("restoreOnly", SHARED347.clone()),
    ])
    .id("RepositoryUpdateRequestDto")
});

pub static SHARED343: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED344: LazyLock<Schema> = LazyLock::new(|| boolean().optional());

pub static SHARED345: LazyLock<Schema> = LazyLock::new(|| array(string()).optional());

pub static SHARED346: LazyLock<Schema> = LazyLock::new(|| RETENTION_POLICY_DTO.nullable().optional());

pub static SHARED347: LazyLock<Schema> = LazyLock::new(|| boolean().optional());

pub static REPOSITORY_UPDATE_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("repository", LOCAL_REPOSITORY_DTO.clone())]).id("RepositoryUpdateResponseDto"));

pub static REPOSITORY_WITH_METRICS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED204.clone()),
        ("worm", SHARED205.clone()),
        ("name", SHARED206.clone()),
        ("siteCode", SHARED207.clone()),
        ("storageClusterCode", SHARED208.clone()),
        ("connectionType", SHARED209.clone()),
        ("metrics", REPOSITORY_METRICS_DTO.clone()),
        ("meter", SHARED216.clone()),
    ])
    .id("RepositoryWithMetricsDto")
});

pub static RESTIC_ENDPOINT_CREATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("name", SHARED348.clone()), ("appendOnly", SHARED349.clone()), ("repositoryId", SHARED351.clone())])
        .id("ResticEndpointCreateRequestDto")
});

pub static SHARED348: LazyLock<Schema> = LazyLock::new(|| {
    string().regex(r#"^[a-z0-9][a-z0-9_-]{0,62}$"#, "").error(
        "Use 1-63 lowercase letters, digits, dashes or underscores, starting \
with a letter or digit",
    )
});

pub static SHARED349: LazyLock<Schema> = LazyLock::new(|| {
    SHARED350.default(JsValue::from(false)).describe(
        "Ignored with repositoryId: the endpoint inherits the append-only \
setting of that repository",
    )
});

pub static SHARED350: LazyLock<Schema> = LazyLock::new(|| boolean().optional());

pub static SHARED351: LazyLock<Schema> = LazyLock::new(|| {
    SHARED352.optional().describe(
        "An existing repository to serve instead of creating one, from \
futoBackupsGetResticEndpointRepositories",
    )
});

pub static SHARED352: LazyLock<Schema> = LazyLock::new(string);

pub static RESTIC_ENDPOINT_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED353.clone()),
        ("name", SHARED354.clone()),
        ("appendOnly", SHARED355.clone()),
        ("repositoryId", SHARED356.clone()),
        ("createdAt", SHARED357.clone()),
        ("sizeBytes", SHARED358.clone()),
    ])
    .id("ResticEndpointDto")
});

pub static SHARED353: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED354: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED355: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED356: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED357: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED358: LazyLock<Schema> = LazyLock::new(|| int().optional());

pub static RESTIC_ENDPOINT_LIST_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("enabled", SHARED359.clone()),
        ("port", SHARED360.clone()),
        ("publicUrl", SHARED361.clone()),
        ("endpoints", SHARED362.clone()),
    ])
    .id("ResticEndpointListResponseDto")
});

pub static SHARED359: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED360: LazyLock<Schema> = LazyLock::new(|| int().optional());

pub static SHARED361: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED362: LazyLock<Schema> = LazyLock::new(|| array(RESTIC_ENDPOINT_DTO.clone()));

pub static RESTIC_ENDPOINT_REPOSITORY_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("id", SHARED363.clone()),
        ("name", SHARED364.clone()),
        ("appendOnly", SHARED365.clone()),
        ("sizeBytes", SHARED366.clone()),
        ("connectionName", SHARED367.clone()),
        ("connectionType", SHARED368.clone()),
        ("thisInstance", SHARED369.clone()),
    ])
    .id("ResticEndpointRepositoryDto")
});

pub static SHARED363: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED364: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED365: LazyLock<Schema> = LazyLock::new(boolean);

pub static SHARED366: LazyLock<Schema> = LazyLock::new(int);

pub static SHARED367: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED368: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED369: LazyLock<Schema> =
    LazyLock::new(|| boolean().describe("The repository belongs to the connection of this instance"));

pub static RESTIC_ENDPOINT_REPOSITORY_LIST_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("repositories", SHARED370.clone())]).id("ResticEndpointRepositoryListResponseDto"));

pub static SHARED370: LazyLock<Schema> = LazyLock::new(|| array(RESTIC_ENDPOINT_REPOSITORY_DTO.clone()));

pub static RESTIC_ENDPOINT_SECRET_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("endpoint", RESTIC_ENDPOINT_DTO.clone()), ("secret", SHARED371.clone())])
        .id("ResticEndpointSecretResponseDto")
});

pub static SHARED371: LazyLock<Schema> = LazyLock::new(|| string().describe("Shown once; only its hash is kept"));

pub static SCHEDULE_CREATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("name", SHARED372.clone()),
        ("paused", SHARED373.clone()),
        ("cron", SHARED374.clone()),
        ("repositories", SHARED375.clone()),
    ])
    .id("ScheduleCreateRequestDto")
});

pub static SHARED372: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED373: LazyLock<Schema> = LazyLock::new(|| boolean().optional().default(JsValue::from(false)));

pub static SHARED374: LazyLock<Schema> =
    LazyLock::new(|| string().refine(closures::is_cron_expression).error("Invalid cron expression"));

pub static SHARED375: LazyLock<Schema> = LazyLock::new(|| array(string()));

pub static SCHEDULE_CREATE_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("schedule", SCHEDULE_DTO.clone())]).id("ScheduleCreateResponseDto"));

pub static SCHEDULE_DEFAULTS_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("daily", SHARED376.clone()), ("weekly", SHARED377.clone()), ("monthly", SHARED378.clone())])
        .id("ScheduleDefaultsDto")
});

pub static SHARED376: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED377: LazyLock<Schema> = LazyLock::new(string);

pub static SHARED378: LazyLock<Schema> = LazyLock::new(string);

pub static SCHEDULE_LIST_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("schedules", SHARED379.clone()), ("defaults", SCHEDULE_DEFAULTS_DTO.clone()), ("tz", SHARED380.clone())])
        .id("ScheduleListResponseDto")
});

pub static SHARED379: LazyLock<Schema> = LazyLock::new(|| array(SCHEDULE_DTO.clone()));

pub static SHARED380: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SCHEDULE_UPDATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("name", SHARED381.clone()),
        ("paused", SHARED382.clone()),
        ("cron", SHARED383.clone()),
        ("repositories", SHARED384.clone()),
    ])
    .id("ScheduleUpdateRequestDto")
});

pub static SHARED381: LazyLock<Schema> = LazyLock::new(|| string().optional());

pub static SHARED382: LazyLock<Schema> = LazyLock::new(|| boolean().optional());

pub static SHARED383: LazyLock<Schema> = LazyLock::new(|| SHARED374.optional());

pub static SHARED384: LazyLock<Schema> = LazyLock::new(|| array(string()).optional());

pub static SCHEDULE_UPDATE_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("schedule", SCHEDULE_DTO.clone())]).id("ScheduleUpdateResponseDto"));

pub static SUPPORT_MODE_RESPONSE_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("remainingRuns", SHARED385.clone()),
        ("streamToFuto", SHARED386.clone()),
        ("includePaths", SHARED387.clone()),
        ("streamingAvailable", SHARED388.clone()),
    ])
    .id("SupportModeResponseDto")
});

pub static SHARED385: LazyLock<Schema> = LazyLock::new(|| {
    int().min(0.0).max(20.0).describe(
        "How many more backup, cleanup, restore and delete runs use verbose \
restic logging",
    )
});

pub static SHARED386: LazyLock<Schema> = LazyLock::new(|| {
    boolean().describe(
        "Stream those runs’ logs to FUTO; requires the support-log-streaming \
feature",
    )
});

pub static SHARED387: LazyLock<Schema> =
    LazyLock::new(|| boolean().describe("Send file paths as-is instead of redacted placeholders"));

pub static SHARED388: LazyLock<Schema> =
    LazyLock::new(|| boolean().describe("Whether this account may stream support logs to FUTO"));

pub static SUPPORT_MODE_UPDATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([
        ("remainingRuns", SHARED385.clone()),
        ("streamToFuto", SHARED386.clone()),
        ("includePaths", SHARED387.clone()),
    ])
    .id("SupportModeUpdateRequestDto")
});

pub static TICKET_CREATE_REQUEST_DTO: LazyLock<Schema> = LazyLock::new(|| {
    object([("action", TICKET_ACTION.clone()), ("repositoryId", SHARED389.clone())]).id("TicketCreateRequestDto")
});

pub static TICKET_ACTION: LazyLock<Schema> =
    LazyLock::new(|| enumeration(["repository.delete", "repository.disable-worm"]).id("TicketAction"));

pub static SHARED389: LazyLock<Schema> = LazyLock::new(|| uuid().describe("Repository the ticket is bound to"));

pub static TICKET_CREATE_RESPONSE_DTO: LazyLock<Schema> =
    LazyLock::new(|| object([("redirectTo", SHARED390.clone())]).id("TicketCreateResponseDto"));

pub static SHARED390: LazyLock<Schema> =
    LazyLock::new(|| string().describe("Identity provider URL the browser must be sent to"));

pub static DTOS: LazyLock<Vec<(&str, Dto)>> = LazyLock::new(|| {
    vec![
        ("announcement/AnnouncementDto", Dto::new("AnnouncementDto", ANNOUNCEMENT_DTO.clone())),
        (
            "announcement/AnnouncementListQueryDto",
            Dto::new("AnnouncementListQueryDto", ANNOUNCEMENT_LIST_QUERY_DTO.clone()),
        ),
        (
            "announcement/AnnouncementListResponseDto",
            Dto::new("AnnouncementListResponseDto", ANNOUNCEMENT_LIST_RESPONSE_DTO.clone()),
        ),
        ("apiKey/ApiKeyCreateRequestDto", Dto::new("ApiKeyCreateRequestDto", API_KEY_CREATE_REQUEST_DTO.clone())),
        ("apiKey/ApiKeyCreateResponseDto", Dto::new("ApiKeyCreateResponseDto", API_KEY_CREATE_RESPONSE_DTO.clone())),
        ("apiKey/ApiKeyDto", Dto::new("ApiKeyDto", API_KEY_DTO.clone())),
        ("apiKey/ApiKeyListResponseDto", Dto::new("ApiKeyListResponseDto", API_KEY_LIST_RESPONSE_DTO.clone())),
        ("auth/CreateSessionRequestDto", Dto::new("CreateSessionRequestDto", CREATE_SESSION_REQUEST_DTO.clone())),
        (
            "auth/DeviceFlowIdentityPollRequestDto",
            Dto::new("DeviceFlowIdentityPollRequestDto", DEVICE_FLOW_IDENTITY_POLL_REQUEST_DTO.clone()),
        ),
        ("auth/DeviceFlowPollDto", Dto::new("DeviceFlowPollDto", DEVICE_FLOW_POLL_DTO.clone())),
        ("auth/DeviceFlowPollRequestDto", Dto::new("DeviceFlowPollRequestDto", DEVICE_FLOW_POLL_REQUEST_DTO.clone())),
        ("auth/DeviceFlowStartDto", Dto::new("DeviceFlowStartDto", DEVICE_FLOW_START_DTO.clone())),
        ("backend/BackendDeleteRequestDto", Dto::new("BackendDeleteRequestDto", BACKEND_DELETE_REQUEST_DTO.clone())),
        ("backend/BackendDto", Dto::new("BackendDto", BACKEND_DTO.clone())),
        (
            "backend/BackendFeaturesResponseDto",
            Dto::new("BackendFeaturesResponseDto", BACKEND_FEATURES_RESPONSE_DTO.clone()),
        ),
        (
            "backend/BackendReferencesResponseDto",
            Dto::new("BackendReferencesResponseDto", BACKEND_REFERENCES_RESPONSE_DTO.clone()),
        ),
        ("backend/BackendResponseDto", Dto::new("BackendResponseDto", BACKEND_RESPONSE_DTO.clone())),
        ("backend/BackendUsageResponseDto", Dto::new("BackendUsageResponseDto", BACKEND_USAGE_RESPONSE_DTO.clone())),
        ("backend/BackendsResponseDto", Dto::new("BackendsResponseDto", BACKENDS_RESPONSE_DTO.clone())),
        (
            "backend/CreateLocalBackendRequestDto",
            Dto::new("CreateLocalBackendRequestDto", CREATE_LOCAL_BACKEND_REQUEST_DTO.clone()),
        ),
        ("billing/BillingCheckoutDto", Dto::new("BillingCheckoutDto", BILLING_CHECKOUT_DTO.clone())),
        (
            "billing/BillingCheckoutRequestDto",
            Dto::new("BillingCheckoutRequestDto", BILLING_CHECKOUT_REQUEST_DTO.clone()),
        ),
        ("billing/BillingCountriesDto", Dto::new("BillingCountriesDto", BILLING_COUNTRIES_DTO.clone())),
        ("billing/BillingDto", Dto::new("BillingDto", BILLING_DTO.clone())),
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
        ("billing/BillingPricingDto", Dto::new("BillingPricingDto", BILLING_PRICING_DTO.clone())),
        ("config/BandwidthDto", Dto::new("BandwidthDto", BANDWIDTH_DTO.clone())),
        ("config/ConfigResponseDto", Dto::new("ConfigResponseDto", CONFIG_RESPONSE_DTO.clone())),
        ("config/ConfigUpdateRequestDto", Dto::new("ConfigUpdateRequestDto", CONFIG_UPDATE_REQUEST_DTO.clone())),
        ("config/ConnectionsDto", Dto::new("ConnectionsDto", CONNECTIONS_DTO.clone())),
        ("config/ConnectionsPlacementDto", Dto::new("ConnectionsPlacementDto", CONNECTIONS_PLACEMENT_DTO.clone())),
        (
            "filesystem/FilesystemListingItemDto",
            Dto::new("FilesystemListingItemDto", FILESYSTEM_LISTING_ITEM_DTO.clone()),
        ),
        (
            "filesystem/FilesystemListingRequestDto",
            Dto::new("FilesystemListingRequestDto", FILESYSTEM_LISTING_REQUEST_DTO.clone()),
        ),
        (
            "filesystem/FilesystemListingResponseDto",
            Dto::new("FilesystemListingResponseDto", FILESYSTEM_LISTING_RESPONSE_DTO.clone()),
        ),
        (
            "integrations/ConfigureImmichDatabaseDumpRequestDto",
            Dto::new("ConfigureImmichDatabaseDumpRequestDto", CONFIGURE_IMMICH_DATABASE_DUMP_REQUEST_DTO.clone()),
        ),
        (
            "integrations/ConfigureImmichIntegrationRequestDto",
            Dto::new("ConfigureImmichIntegrationRequestDto", CONFIGURE_IMMICH_INTEGRATION_REQUEST_DTO.clone()),
        ),
        (
            "integrations/ConfigureImmichIntegrationResponseDto",
            Dto::new("ConfigureImmichIntegrationResponseDto", CONFIGURE_IMMICH_INTEGRATION_RESPONSE_DTO.clone()),
        ),
        ("integrations/ImmichBackupStatusDto", Dto::new("ImmichBackupStatusDto", IMMICH_BACKUP_STATUS_DTO.clone())),
        (
            "integrations/ImmichDatabaseDumpConfigDto",
            Dto::new("ImmichDatabaseDumpConfigDto", IMMICH_DATABASE_DUMP_CONFIG_DTO.clone()),
        ),
        (
            "integrations/ImmichIntegrationConfigurationDto",
            Dto::new("ImmichIntegrationConfigurationDto", IMMICH_INTEGRATION_CONFIGURATION_DTO.clone()),
        ),
        ("integrations/ImmichIntegrationDto", Dto::new("ImmichIntegrationDto", IMMICH_INTEGRATION_DTO.clone())),
        ("integrations/ImmichLibraryDto", Dto::new("ImmichLibraryDto", IMMICH_LIBRARY_DTO.clone())),
        (
            "integrations/ImmichRollbackRequestDto",
            Dto::new("ImmichRollbackRequestDto", IMMICH_ROLLBACK_REQUEST_DTO.clone()),
        ),
        ("integrations/ImmichStateDto", Dto::new("ImmichStateDto", IMMICH_STATE_DTO.clone())),
        (
            "integrations/IntegrationsResponseDto",
            Dto::new("IntegrationsResponseDto", INTEGRATIONS_RESPONSE_DTO.clone()),
        ),
        ("job/JobDto", Dto::new("JobDto", JOB_DTO.clone())),
        ("job/JobListRequestDto", Dto::new("JobListRequestDto", JOB_LIST_REQUEST_DTO.clone())),
        ("job/JobListResponseDto", Dto::new("JobListResponseDto", JOB_LIST_RESPONSE_DTO.clone())),
        ("job/JobOutcomeDto", Dto::new("JobOutcomeDto", JOB_OUTCOME_DTO.clone())),
        ("job/JobProgressDto", Dto::new("JobProgressDto", JOB_PROGRESS_DTO.clone())),
        (
            "onboarding/ContinueAfterRestoreResponse",
            Dto::new("ContinueAfterRestoreResponse", CONTINUE_AFTER_RESTORE_RESPONSE.clone()),
        ),
        (
            "onboarding/CurrentRecoveryKeyResponse",
            Dto::new("CurrentRecoveryKeyResponse", CURRENT_RECOVERY_KEY_RESPONSE.clone()),
        ),
        (
            "onboarding/ImportRecoveryKeyRequest",
            Dto::new("ImportRecoveryKeyRequest", IMPORT_RECOVERY_KEY_REQUEST.clone()),
        ),
        (
            "onboarding/OnboardingStatusResponseDto",
            Dto::new("OnboardingStatusResponseDto", ONBOARDING_STATUS_RESPONSE_DTO.clone()),
        ),
        ("param/UUIDParamDto", Dto::new("UUIDParamDto", object([("id", uuid())]))),
        ("repository/BackupRunDto", Dto::new("BackupRunDto", BACKUP_RUN_DTO.clone())),
        ("repository/GetSnapshotResponseDto", Dto::new("GetSnapshotResponseDto", GET_SNAPSHOT_RESPONSE_DTO.clone())),
        (
            "repository/InspectedLocalRepositoryDto",
            Dto::new("InspectedLocalRepositoryDto", INSPECTED_LOCAL_REPOSITORY_DTO.clone()),
        ),
        ("repository/JobResponseDto", Dto::new("JobResponseDto", JOB_RESPONSE_DTO.clone())),
        (
            "repository/ListSnapshotsResponseDto",
            Dto::new("ListSnapshotsResponseDto", LIST_SNAPSHOTS_RESPONSE_DTO.clone()),
        ),
        ("repository/LocalRepositoryDto", Dto::new("LocalRepositoryDto", LOCAL_REPOSITORY_DTO.clone())),
        ("repository/RepositoryBackendDto", Dto::new("RepositoryBackendDto", REPOSITORY_BACKEND_DTO.clone())),
        ("repository/RepositoryBackendsDto", Dto::new("RepositoryBackendsDto", REPOSITORY_BACKENDS_DTO.clone())),
        (
            "repository/RepositoryBackupStateDto",
            Dto::new("RepositoryBackupStateDto", REPOSITORY_BACKUP_STATE_DTO.clone()),
        ),
        (
            "repository/RepositoryCheckImportResponseDto",
            Dto::new("RepositoryCheckImportResponseDto", REPOSITORY_CHECK_IMPORT_RESPONSE_DTO.clone()),
        ),
        (
            "repository/RepositoryConfigurationDto",
            Dto::new("RepositoryConfigurationDto", REPOSITORY_CONFIGURATION_DTO.clone()),
        ),
        (
            "repository/RepositoryCreateRequestDto",
            Dto::new("RepositoryCreateRequestDto", REPOSITORY_CREATE_REQUEST_DTO.clone()),
        ),
        (
            "repository/RepositoryCreateResponseDto",
            Dto::new("RepositoryCreateResponseDto", REPOSITORY_CREATE_RESPONSE_DTO.clone()),
        ),
        ("repository/RepositoryDto", Dto::new("RepositoryDto", REPOSITORY_DTO.clone())),
        (
            "repository/RepositoryImportRequestDto",
            Dto::new("RepositoryImportRequestDto", REPOSITORY_IMPORT_REQUEST_DTO.clone()),
        ),
        (
            "repository/RepositoryInspectResponseDto",
            Dto::new("RepositoryInspectResponseDto", REPOSITORY_INSPECT_RESPONSE_DTO.clone()),
        ),
        (
            "repository/RepositoryListResponseDto",
            Dto::new("RepositoryListResponseDto", REPOSITORY_LIST_RESPONSE_DTO.clone()),
        ),
        ("repository/RepositoryMeterDto", Dto::new("RepositoryMeterDto", REPOSITORY_METER_DTO.clone())),
        ("repository/RepositoryMetricsDto", Dto::new("RepositoryMetricsDto", REPOSITORY_METRICS_DTO.clone())),
        (
            "repository/RepositoryPrimaryBackendReconfigureRequestDto",
            Dto::new(
                "RepositoryPrimaryBackendReconfigureRequestDto",
                REPOSITORY_PRIMARY_BACKEND_RECONFIGURE_REQUEST_DTO.clone(),
            ),
        ),
        (
            "repository/RepositorySnapshotRestoreFromPointRequestDto",
            Dto::new(
                "RepositorySnapshotRestoreFromPointRequestDto",
                REPOSITORY_SNAPSHOT_RESTORE_FROM_POINT_REQUEST_DTO.clone(),
            ),
        ),
        (
            "repository/RepositorySnapshotRestoreRequestDto",
            Dto::new("RepositorySnapshotRestoreRequestDto", REPOSITORY_SNAPSHOT_RESTORE_REQUEST_DTO.clone()),
        ),
        (
            "repository/RepositorySyncDeletionResponseDto",
            Dto::new("RepositorySyncDeletionResponseDto", REPOSITORY_SYNC_DELETION_RESPONSE_DTO.clone()),
        ),
        (
            "repository/RepositoryUpdateRequestDto",
            Dto::new("RepositoryUpdateRequestDto", REPOSITORY_UPDATE_REQUEST_DTO.clone()),
        ),
        (
            "repository/RepositoryUpdateResponseDto",
            Dto::new("RepositoryUpdateResponseDto", REPOSITORY_UPDATE_RESPONSE_DTO.clone()),
        ),
        (
            "repository/RepositoryWithMetricsDto",
            Dto::new("RepositoryWithMetricsDto", REPOSITORY_WITH_METRICS_DTO.clone()),
        ),
        ("repository/RetentionPolicyDto", Dto::new("RetentionPolicyDto", RETENTION_POLICY_DTO.clone())),
        ("repository/SnapshotDto", Dto::new("SnapshotDto", SNAPSHOT_DTO.clone())),
        ("repository/SnapshotSummaryDto", Dto::new("SnapshotSummaryDto", SNAPSHOT_SUMMARY_DTO.clone())),
        (
            "resticEndpoint/ResticEndpointCreateRequestDto",
            Dto::new("ResticEndpointCreateRequestDto", RESTIC_ENDPOINT_CREATE_REQUEST_DTO.clone()),
        ),
        ("resticEndpoint/ResticEndpointDto", Dto::new("ResticEndpointDto", RESTIC_ENDPOINT_DTO.clone())),
        (
            "resticEndpoint/ResticEndpointListResponseDto",
            Dto::new("ResticEndpointListResponseDto", RESTIC_ENDPOINT_LIST_RESPONSE_DTO.clone()),
        ),
        (
            "resticEndpoint/ResticEndpointRepositoryDto",
            Dto::new("ResticEndpointRepositoryDto", RESTIC_ENDPOINT_REPOSITORY_DTO.clone()),
        ),
        (
            "resticEndpoint/ResticEndpointRepositoryListResponseDto",
            Dto::new("ResticEndpointRepositoryListResponseDto", RESTIC_ENDPOINT_REPOSITORY_LIST_RESPONSE_DTO.clone()),
        ),
        (
            "resticEndpoint/ResticEndpointSecretResponseDto",
            Dto::new("ResticEndpointSecretResponseDto", RESTIC_ENDPOINT_SECRET_RESPONSE_DTO.clone()),
        ),
        (
            "schedule/ScheduleCreateRequestDto",
            Dto::new("ScheduleCreateRequestDto", SCHEDULE_CREATE_REQUEST_DTO.clone()),
        ),
        (
            "schedule/ScheduleCreateResponseDto",
            Dto::new("ScheduleCreateResponseDto", SCHEDULE_CREATE_RESPONSE_DTO.clone()),
        ),
        ("schedule/ScheduleDefaultsDto", Dto::new("ScheduleDefaultsDto", SCHEDULE_DEFAULTS_DTO.clone())),
        ("schedule/ScheduleDto", Dto::new("ScheduleDto", SCHEDULE_DTO.clone())),
        ("schedule/ScheduleListResponseDto", Dto::new("ScheduleListResponseDto", SCHEDULE_LIST_RESPONSE_DTO.clone())),
        (
            "schedule/ScheduleUpdateRequestDto",
            Dto::new("ScheduleUpdateRequestDto", SCHEDULE_UPDATE_REQUEST_DTO.clone()),
        ),
        (
            "schedule/ScheduleUpdateResponseDto",
            Dto::new("ScheduleUpdateResponseDto", SCHEDULE_UPDATE_RESPONSE_DTO.clone()),
        ),
        ("supportMode/SupportModeResponseDto", Dto::new("SupportModeResponseDto", SUPPORT_MODE_RESPONSE_DTO.clone())),
        (
            "supportMode/SupportModeUpdateRequestDto",
            Dto::new("SupportModeUpdateRequestDto", SUPPORT_MODE_UPDATE_REQUEST_DTO.clone()),
        ),
        ("ticket/TicketCreateRequestDto", Dto::new("TicketCreateRequestDto", TICKET_CREATE_REQUEST_DTO.clone())),
        ("ticket/TicketCreateResponseDto", Dto::new("TicketCreateResponseDto", TICKET_CREATE_RESPONSE_DTO.clone())),
    ]
});

pub fn dto(name: &str) -> Dto {
    let found = DTOS.iter().find(|(known, _)| *known == name);
    found.unwrap_or_else(|| panic!("no DTO named {name}")).1.clone()
}
