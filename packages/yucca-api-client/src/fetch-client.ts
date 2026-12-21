/**
 * yucca
 * 1.0.0
 * DO NOT MODIFY - This file has been generated using oazapfts.
 * See https://www.npmjs.com/package/oazapfts
 */
import * as Oazapfts from "@oazapfts/runtime";
import * as QS from "@oazapfts/runtime/query";
export const defaults: Oazapfts.Defaults<Oazapfts.CustomHeaders> = {
    headers: {},
    baseUrl: "/"
};
const oazapfts = Oazapfts.runtime(defaults);
export const servers = {
    server1: "/"
};
export type ApiTokenScope = "account:read" | "repositories:read" | "repositories:write" | "metrics:write" | "connections:read" | "connections:write" | "notifications:read" | "notifications:write" | "billing:read";
export type AuthDto = {
    id: string;
    name: string;
    email: string;
    /** Null when authenticated with an API token */
    sessionId: string | null;
    /** Null when authenticated with a session */
    apiTokenId: string | null;
    /** What the API token may do; null for a session, which may do anything */
    scopes: ApiTokenScope[] | null;
    connectionId: string | null;
    features: {
        [key: string]: boolean;
    };
};
export type DeviceFlowStartDto = {
    /** Device verification code */
    deviceCode: string;
    /** End-user verification code */
    userCode: string;
    /** End-user verification URI */
    verificationUri: string;
    /** Verification URI including the user code */
    verificationUriComplete?: string;
    /** Seconds until the device code expires */
    expiresIn: number;
    /** Minimum seconds between polls */
    interval?: number;
};
export type DeviceFlowPollRequestDto = {
    /** Device verification code */
    deviceCode: string;
    /** immich | standalone | restic | macos | windows | linux */
    connectionType?: string;
    /** Instance name, e.g. a hostname */
    connectionName?: string;
};
export type DeviceFlowPollStatus = "PENDING" | "SLOW_DOWN" | "SUCCESS" | "FAILURE";
export type DeviceFlowFailureReason = "UNKNOWN" | "FEATURE_NOT_ENABLED" | "EXPIRED" | "ACCESS_DENIED" | "UNSUPPORTED_CONNECTION_TYPE";
export type DeviceFlowPollDto = {
    status: DeviceFlowPollStatus;
    /** Device session token */
    accessToken?: string;
    /** Authenticated user ID */
    userId?: string;
    /** Failure reason */
    reason?: DeviceFlowFailureReason;
};
export type DeviceFlowIdentityPollRequestDto = {
    /** Device verification code */
    deviceCode: string;
};
export type DeviceFlowEventType = "START" | "SUCCESS" | "FAILURE";
export type DeviceFlowEventDto = {
    "type": DeviceFlowEventType;
    userCode?: string;
    verificationUri?: string;
    accessToken?: string;
    userId?: string;
    reason?: DeviceFlowFailureReason;
};
export type TicketAction = "repository.delete" | "repository.disable-worm" | "connection.delete";
export type TicketCreateRequestDto = {
    action: TicketAction;
    /** Repository the ticket is bound to, for repository actions */
    repositoryId?: string;
    /** Connection the ticket is bound to, for connection actions */
    connectionId?: string;
};
export type TicketCreateResponseDto = {
    /** IdP URL the browser must be sent to */
    redirectTo: string;
};
export type RepositoryBackupStatus = "incomplete" | "complete" | "warn" | "failed" | "cancelled";
export type RepositoryMetricsDto = {
    sizeBytes: number;
    lastStarted?: string | null;
    lastBackup?: string | null;
    lastBackupStatus?: (RepositoryBackupStatus) | null;
    lastBackupDuration?: number | null;
};
export type RepositoryMeterDto = {
    sizeBytes: number;
    objectCount: number;
    lastUpdated: string | null;
};
export type TicketConnectionDto = {
    id: string;
    name: string;
    repositoryCount: number;
    /** Rolled-up storage across the connection’s repositories (RGW size). */
    sizeBytes: number;
};
export type TicketDto = {
    id: string;
    action: TicketAction;
    repositoryId: string | null;
    repositoryName: string | null;
    metrics: (RepositoryMetricsDto) | null;
    meter?: RepositoryMeterDto;
    /** Set for connection actions */
    connection: (TicketConnectionDto) | null;
};
export type BillingStatus = "new" | "active" | "inactive";
export type BillingRoute = "provider_merchant" | "self_managed";
export type BillingInactiveReason = "payment_failed" | "cancelled";
export type BillingDto = {
    /** Whether this deployment takes payments */
    enabled: boolean;
    /** Whether new backups need an active subscription */
    required: boolean;
    /** When usage starts being charged, in UTC */
    startsAt: string | null;
    /** Whether usage is being charged */
    started: boolean;
    /** Price per terabyte-month this account pays, in cents/minor unit. Read from the provider on every request. */
    pricePerTerabyteMonth: string | null;
    /** Currency of the price and the minimum charge */
    currency: string | null;
    /** Minimum required charge, in cents/minor unit. */
    minimumCharge: number | null;
    /** The least usage a period with any usage is charged for */
    minimumMegabyteMonths: number;
    /** What the least usage costs, in cents/minor unit. Null charges it at the price. */
    minimumMegabyteMonthsCharge: number | null;
    /** How long backups continue after a failed payment */
    gracePeriodDays: number;
    /** How long data is kept after a subscription ends */
    retentionDays: number;
    /** How long a user who leaves or is removed from a family waits before joining another */
    rejoinWaitDays: number;
    status: (BillingStatus) | null;
    route: (BillingRoute) | null;
    currentPeriodStart: string | null;
    currentPeriodEnd: string | null;
    cancelAt: string | null;
    /** Why the subscription is inactive, when it is */
    inactiveReason: (BillingInactiveReason) | null;
    /** When the current payment failure started */
    paymentFailedAt: string | null;
    estimate: {
        megabyteMonths: number;
        /** Usage from earlier periods not charged yet */
        carriedOverMegabyteMonths: number;
        /** In the minor unit of the currency, including carried-over usage */
        amount: number;
        currency: string;
    } | null;
    statements: {
        id: string;
        status: string;
        periodStart: string;
        periodEnd: string;
        /** Usage in this period */
        megabyteMonths: number;
        /** Usage from earlier periods charged in this statement */
        carriedOverMegabyteMonths: number;
        /** Whether this period was not charged and its usage carried to a later period */
        carriedForward: boolean;
        subtotal: number;
        tax: number;
        total: number;
        currency: string;
        documentUrl: string | null;
    }[];
    /** Backups this user pays for, or must pay for to keep, including their family members'. 0 when someone else pays. */
    activeBackups: number;
    /** Storage this user pays for now, in bytes, including their family members'. 0 when someone else pays. */
    billableBytes: number;
    /** The family's owner, when someone else pays for this account */
    payer: {
        name: string;
        backupsAllowed: boolean;
    } | null;
    /** When the family this user left today stops paying for their backups */
    coveredUntil: string | null;
    /** Free storage covering all current usage without a subscription. */
    entitlement: {
        /** Free decimal GB shared by the family. Omitted for unlimited storage. */
        freeGigabytes?: number;
        /** Whether current billable storage exceeds the allowance. */
        overQuota?: boolean;
        /** When storage stops being free. Null when it never does. */
        endsAt: string | null;
    } | null;
    storageCredits?: {
        available: number;
        covered: number;
        periodEnd: string | null;
        minimum: number;
        access: boolean;
        history: {
            id: string;
            source: "staff" | "offer" | "purchase";
            createdAt: string;
            endsAt: string | null;
            revokedAt: string | null;
            amount: number;
            spent: number;
            available: number;
        }[];
    };
    /** Limited storage available without a subscription, including when over quota. */
    storageAllowance?: {
        /** Free decimal GB shared by the family. Omitted for unlimited storage. */
        freeGigabytes?: number;
        /** Whether current billable storage exceeds the allowance. */
        overQuota?: boolean;
        /** When storage stops being free. Null when it never does. */
        endsAt: string | null;
    };
    /** Larger allowance available with a subscription. Replaces the subscription-free allowance. */
    subscriptionEntitlement?: {
        /** Free decimal GB shared by the family. Omitted for unlimited storage. */
        freeGigabytes?: number;
        /** Whether current billable storage exceeds the allowance. */
        overQuota?: boolean;
        /** When storage stops being free. Null when it never does. */
        endsAt: string | null;
        /** Whether the payer has an active subscription. */
        active: boolean;
        /** This allowance is additional to the base plan, whose minimum still applies. */
        keepMinimum?: boolean;
        /** Storage covered by a separate grant that also waives the minimum. */
        minimumWaivedGigabytes?: number;
        /** When the separate base price waiver ends. */
        minimumWaivedUntil?: string;
    };
};
export type BillingPricingDto = {
    /** Price per terabyte-month for new subscriptions, in cents/minor unit. Null when it cannot be read. */
    pricePerTerabyteMonth: string | null;
    /** Currency of the price */
    currency: string | null;
    /** The least usage a period with any usage is charged for */
    minimumMegabyteMonths: number;
    /** What the least usage costs, in cents/minor unit. Null charges it at the price. */
    minimumMegabyteMonthsCharge: number | null;
    /** When usage starts being charged, in UTC */
    startsAt: string | null;
};
export type BillingUsageDto = {
    /** Billing periods with recorded usage, newest first */
    periods: {
        periodStart: string;
        periodEnd: string;
        usage: {
            day: string;
            megabyteMonths: number;
        }[];
    }[];
};
export type BillingCountriesDto = {
    countries: {
        /** ISO 3166-1 alpha-2 code checkout accepts */
        code: string;
        /** Whether FUTO Backups can take payments from this country */
        supported: boolean;
        /** Where this country pays, when it can */
        route: ("provider_merchant" | "self_managed" | null) | null;
    }[];
};
export type BillingCheckoutRequestDto = {
    country: string;
};
export type BillingCheckoutDto = {
    /** Where to send the browser to pay on Stripe's page */
    url: string | null;
    /** What the card form on the billing page needs, for countries paid there */
    payment: {
        publishableKey: string;
        customerSessionClientSecret: string;
        /** POST this URL from client to confirm the client's IP for billing purposes */
        ipConfirmationUrl: string | null;
    } | null;
};
export type BillingPaymentRequestDto = {
    country: string;
    /** The ConfirmationToken the card form made */
    confirmationToken: string;
};
export type BillingPaymentDto = {
    status: "active" | "requires_action";
    subscription: string;
    /** For the bank check the browser must show, when one is needed */
    clientSecret: string | null;
};
export type BillingPaymentFinishRequestDto = {
    /** The subscription whose bank check just finished */
    subscription: string;
};
export type BillingRedirectDto = {
    /** Where to send the browser next */
    url: string;
};
export type BillingPaymentMethodDto = {
    /** Where to send the browser to change the card on Stripe's page */
    url: string | null;
    /** What the card form on the billing page needs, for subscriptions paid there */
    form: {
        publishableKey: string;
        customerSessionClientSecret: string;
        /** POST this URL from client to confirm the client's IP for billing purposes */
        ipConfirmationUrl: string | null;
        country: string;
    } | null;
};
export type BillingPaymentMethodReplaceRequestDto = {
    /** The ConfirmationToken the card form made */
    confirmationToken: string;
};
export type BillingPaymentMethodResultDto = {
    status: "replaced" | "requires_action";
    setupIntent: string;
    /** For the bank check the browser must show, when one is needed */
    clientSecret: string | null;
};
export type BillingPaymentMethodFinishRequestDto = {
    /** The card setup whose bank check just finished */
    setupIntent: string;
};
export type MetaConfigDto = {
    restic_pack_size_mib: number;
    /** Client-evaluated expression: integers, cores, min, max, + - * / */
    connections_math: string;
};
export type MetaConfigOverridesDto = {
    restic_pack_size_mib?: number;
    /** Client-evaluated expression: integers, cores, min, max, + - * / */
    connections_math?: string;
};
export type MetaClusterDto = {
    code: string;
    display_name: string;
    /** Per-cluster overrides of the global and site config */
    cluster_config: MetaConfigOverridesDto;
};
export type MetaSiteDto = {
    code: string;
    display_name: string;
    description: string;
    rest_url: string;
    default_cluster: string;
    /** Per-site overrides of the global config */
    site_config: MetaConfigOverridesDto;
    clusters: MetaClusterDto[];
};
export type MetaResponseDto = {
    api_root: string;
    config: MetaConfigDto;
    default_site: string;
    sites: MetaSiteDto[];
};
export type ConnectionDto = {
    id: string;
    "type": "immich" | "standalone" | "restic" | "macos" | "windows" | "linux";
    name: string;
    createdAt: string;
    lastSeenAt: string | null;
    repositoryCount: number;
    /** Devices signed in to this connection; deleting it while any are requires `force`, which signs them out. */
    sessionCount: number;
    /** Rolled-up storage across this connection’s repositories (RGW size). */
    sizeBytes: number;
    /** Rolled-up object count across this connection’s repositories. */
    objectCount: number;
    /** Billed bytes: per-object min-size floor applied (immich exempt). */
    billableBytes: number;
};
export type ConnectionListResponseDto = {
    connections: ConnectionDto[];
};
export type ConnectionCreateRequestDto = {
    "type": "immich" | "standalone" | "restic" | "macos" | "windows" | "linux";
    name: string;
};
export type ConnectionResponseDto = {
    connection: ConnectionDto;
};
export type ConnectionUpdateRequestDto = {
    name: string;
};
export type ConnectionAdoptRequestDto = {
    /** Repositories to move to this one, from the default connection or a connection of the same type */
    repositoryIds: string[];
};
export type FamilyMemberDto = {
    userId: string;
    name: string;
    email: string;
    joinedAt: string;
    isOwner: boolean;
    /** Billed bytes across the member’s connections; only the owner and the member themselves see it. */
    billableBytes: number | null;
};
export type FamilyInviteDto = {
    id: string;
    email: string;
    createdAt: string;
    expiresAt: string;
    emailSent: boolean;
};
export type FamilyResponseDto = {
    id: string;
    isOwner: boolean;
    /** The caller owns this family and has the families feature. */
    canInvite: boolean;
    members: FamilyMemberDto[];
    /** Pending invites; empty unless the caller is the owner. */
    invites: FamilyInviteDto[];
    /** Billed bytes across every member; owner only. */
    totalBillableBytes: number | null;
};
export type FamilyInviteCreateRequestDto = {
    email: string;
};
export type FamilyInviteCreateResponseDto = {
    invite: FamilyInviteDto;
    /** Single-use link to share; also emailed when email delivery is configured. */
    inviteUrl: string;
};
export type FamilyInvitePreviewDto = {
    ownerName: string;
    expiresAt: string;
};
export type FamilyJoinRequestDto = {
    token: string;
};
export type DiscordInviteResponseDto = {
    discordUsername: string;
};
export type DiscordLinkRequestResponseDto = {
    discordUsername: string;
};
export type BackupStatus = "incomplete" | "complete" | "warn" | "failed" | "cancelled" | "skipped";
export type SubmitBackupEndRequestDto = {
    status?: BackupStatus;
    success?: boolean;
    durationMs: number;
};
export type SubmitUpdateSizeRequestDto = {
    sizeBytes: number;
};
export type SubmitStructuredLogRequestDto = {
    summary: string;
    data: {
        [key: string]: any;
    };
};
export type RepositoryMetricsHistoryDto = {
    id: string;
    repositoryId: string;
    createdAt: string;
    sizeBytes?: number | null;
    started?: string | null;
    backup?: string | null;
    backupStatus?: (BackupStatus) | null;
    backupDuration?: number | null;
};
export type RepositoryMetricsHistoryListResponseDto = {
    items: RepositoryMetricsHistoryDto[];
    nextCursor: string | null;
};
export type BackupNotificationFrequency = "every" | "change";
export type BackupNotificationPreferencesDto = {
    onSuccess: boolean;
    onWarning: boolean;
    onFailure: boolean;
    /** `every`: email each matching result. `change`: only when a result differs from the previous one. */
    frequency: BackupNotificationFrequency;
    /** Email when no backup succeeds by the time the reported schedule expects one. */
    onOverdue: boolean;
    /** How long after a scheduled run to wait for a successful backup before emailing. */
    overdueGraceHours: number;
};
export type ConnectionBackupNotificationsDto = {
    connectionId: string;
    connectionName: string;
    connectionType: "immich" | "standalone" | "restic" | "macos" | "windows" | "linux";
    /** Null when the connection uses the defaults. */
    "override": (BackupNotificationPreferencesDto) | null;
    /** A repository of this connection reported its backup schedule, so missed backups are detected. */
    reportsSchedule: boolean;
};
export type BackupNotificationSettingsDto = {
    /** Where notifications are sent. */
    email: string;
    /** Email delivery is configured on this deployment. */
    emailEnabled: boolean;
    defaults: BackupNotificationPreferencesDto;
    connections: ConnectionBackupNotificationsDto[];
};
export type BackupNotificationPreferencesUpdateDto = {
    onSuccess: boolean;
    onWarning: boolean;
    onFailure: boolean;
    /** `every`: email each matching result. `change`: only when a result differs from the previous one. */
    frequency: BackupNotificationFrequency;
    /** Email when no backup succeeds by the time the reported schedule expects one. */
    onOverdue?: boolean;
    /** How long after a scheduled run to wait for a successful backup before emailing. */
    overdueGraceHours?: number;
};
export type RepositoryCreateRequestDto = {
    name: string;
    worm: boolean;
    /** Internal site code from /meta; defaults to default_site */
    site?: string;
};
export type RepositoryScheduleStatusDto = {
    paused: boolean;
    /** When a successful backup was due by, while none has finished since. */
    overdueSince: string | null;
};
export type RepositoryWithMetricsDto = {
    id: string;
    worm: boolean;
    name: string;
    /** Stable internal site code the repository lives in */
    siteCode: string | null;
    /** Stable, globally unique internal storage cluster code */
    storageClusterCode: string | null;
    connectionId: string;
    connectionType: string;
    metrics: RepositoryMetricsDto;
    meter?: RepositoryMeterDto;
    /** Null until the client reports its backup schedule. */
    schedule: (RepositoryScheduleStatusDto) | null;
};
export type RepositoryCreateResponseDto = {
    repository: RepositoryWithMetricsDto;
};
export type RepositoryListResponseDto = {
    repositories: RepositoryWithMetricsDto[];
};
export type RepositoryGetResponseDto = {
    repository: RepositoryWithMetricsDto;
};
export type RepositoryUpdateRequestDto = {
    name?: string;
    worm?: boolean;
};
export type RepositoryUpdateResponseDto = {
    repository: RepositoryWithMetricsDto;
};
export type BackupScheduleDto = {
    /** Cron expression, with an optional leading seconds field. */
    cron: string;
    /** IANA time zone the cron expression is evaluated in. */
    timezone: string;
};
export type RepositoryScheduleRequestDto = {
    /** Empty when backups only run manually. */
    schedules: BackupScheduleDto[];
    paused: boolean;
    /** How long the client may hold a scheduled run back, such as while waiting for power or Wi-Fi. */
    graceSeconds?: number;
};
export type RepositoryCreateResticUrlDto = {
    url: string;
};
export type SupportLogSessionCreateRequestDto = {
    jobId: string;
    jobName: string;
    /** Whether the streamed lines carry file paths or redacted placeholders */
    includesPaths: boolean;
    clientVersion?: string;
};
export type SupportLogSessionTokenDto = {
    id: string;
    /** Bearer token for the support-logs streamer, bound to this session */
    token: string;
    /** Where to POST the session’s log batches */
    url: string;
    expiresAt: string;
};
export type TestingGroupInvitePreviewDto = {
    name: string;
    description: string | null;
};
export type TestingGroupJoinRequestDto = {
    token: string;
};
export type TestingGroupJoinResponseDto = {
    /** The link was not used up because the user was already in the group */
    alreadyMember: boolean;
};
export type AnnouncementApp = "web" | "immich" | "standalone" | "macos" | "windows";
export type AnnouncementSeverity = "info" | "success" | "warning" | "danger";
export type AnnouncementDto = {
    id: string;
    title: string;
    /** Plain text; may contain line breaks */
    body: string;
    severity: AnnouncementSeverity;
    /** Clients remember dismissals locally, keyed by id */
    dismissable: boolean;
    link: {
        label: string;
        url: string;
    } | null;
    expiresAt: string;
};
export type AnnouncementListDto = {
    /** Most severe first, then newest first */
    items: AnnouncementDto[];
};
export type EmailSubscriptionDto = {
    email: string;
    /** Whether marketing email reaches this address */
    subscribed: boolean;
    /** Email to this address bounced, so nothing is sent to it */
    bounced: boolean;
};
export type SessionKind = "web" | "device";
export type UserSessionDto = {
    id: string;
    /** Null for sessions created before kinds were recorded */
    kind: (SessionKind) | null;
    /** Whether this is the session making the request */
    current: boolean;
    /** Null for sessions created before this was recorded */
    createdAt: string | null;
    lastSeenAt: string | null;
    lastSeenIp: string | null;
    userAgent: string | null;
    /** The connection a device session is bound to */
    connection: {
        id: string;
        name: string;
        "type": "immich" | "standalone" | "restic" | "macos" | "windows" | "linux";
    } | null;
};
export type UserSessionListResponseDto = {
    sessions: UserSessionDto[];
};
export type UserSessionRevokeOthersResponseDto = {
    /** Number of web sessions signed out */
    revoked: number;
};
export type ApiTokenDto = {
    id: string;
    name: string;
    /** The first characters of the token, to tell tokens apart */
    prefix: string;
    /** A write scope also grants the matching read scope */
    scopes: ApiTokenScope[];
    createdAt: string;
    /** Null when the token never expires */
    expiresAt: string | null;
    lastUsedAt: string | null;
    lastUsedIp: string | null;
};
export type ApiTokenListResponseDto = {
    tokens: ApiTokenDto[];
};
export type ApiTokenCreateRequestDto = {
    name: string;
    scopes: ApiTokenScope[];
    /** Null for a token that never expires */
    expiresAt: string | null;
};
export type ApiTokenCreateResponseDto = {
    token: ApiTokenDto;
    /** Shown once; send it as "Authorization: Bearer <secret>" */
    secret: string;
};
export type ApiTokenUpdateRequestDto = {
    name: string;
};
export type ApiTokenRotateRequestDto = {
    /** Null for a token that never expires */
    expiresAt: string | null;
};
export type WebhookEventType = "backup.started" | "backup.succeeded" | "backup.warning" | "backup.failed" | "backup.overdue" | "backup.recovered" | "webhook.test";
export type WebhookDisabledReason = "user" | "failing";
export type WebhookEndpointDto = {
    id: string;
    url: string;
    description: string;
    eventTypes: WebhookEventType[];
    enabled: boolean;
    disabledAt: string | null;
    /** `failing`: disabled automatically after every delivery failed for 5 days */
    disabledReason: (WebhookDisabledReason) | null;
    /** Set while deliveries keep failing; cleared by a success */
    failingSince: string | null;
    createdAt: string;
};
export type WebhookEndpointListResponseDto = {
    endpoints: WebhookEndpointDto[];
};
export type WebhookEndpointCreateRequestDto = {
    url: string;
    description?: string;
    eventTypes: WebhookEventType[];
};
export type WebhookEndpointSecretResponseDto = {
    endpoint: WebhookEndpointDto;
    /** Shown once. Verify the webhook-signature header with it (Standard Webhooks). */
    secret: string;
};
export type WebhookEndpointUpdateRequestDto = {
    url?: string;
    description?: string;
    eventTypes?: WebhookEventType[];
    /** Enabling clears an automatic disable */
    enabled?: boolean;
};
export type WebhookDeliveryStatus = "pending" | "succeeded" | "failed";
export type WebhookDeliveryDto = {
    id: string;
    /** Sent as the webhook-id header; identical across retries */
    messageId: string;
    eventType: WebhookEventType;
    payload: {
        [key: string]: any;
    };
    status: WebhookDeliveryStatus;
    attempts: number;
    nextAttemptAt: string | null;
    lastAttemptAt: string | null;
    responseStatus: number | null;
    responseBody: string | null;
    error: string | null;
    createdAt: string;
};
export type WebhookDeliveryListResponseDto = {
    items: WebhookDeliveryDto[];
    nextCursor: string | null;
};
export function getAuth(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: AuthDto;
    }>("/api/auth", {
        ...opts
    }));
}
export function logout(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/auth/logout", {
        ...opts
    }));
}
export function oidcAuthorize(codeChallenge: string, state: string, { redirect, familyInvite, discordInvite, inviteCode }: {
    redirect?: string;
    familyInvite?: string;
    discordInvite?: string;
    inviteCode?: string;
} = {}, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/auth/oidc/login${QS.query(QS.explode({
        code_challenge: codeChallenge,
        state,
        redirect,
        family_invite: familyInvite,
        discord_invite: discordInvite,
        invite_code: inviteCode
    }))}`, {
        ...opts
    }));
}
export function oidcCallback(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/auth/oidc/callback", {
        ...opts
    }));
}
export function oidcDeviceAuthorize(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: DeviceFlowStartDto;
    }>("/api/auth/oidc/device/authorize", {
        ...opts,
        method: "POST"
    }));
}
export function oidcDeviceToken(deviceFlowPollRequestDto: DeviceFlowPollRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: DeviceFlowPollDto;
    }>("/api/auth/oidc/device/token", oazapfts.json({
        ...opts,
        method: "POST",
        body: deviceFlowPollRequestDto
    })));
}
export function oidcDeviceIdentity(deviceFlowIdentityPollRequestDto: DeviceFlowIdentityPollRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: DeviceFlowPollDto;
    }>("/api/auth/oidc/device/identity/token", oazapfts.json({
        ...opts,
        method: "POST",
        body: deviceFlowIdentityPollRequestDto
    })));
}
/**
 * Use POST /auth/oidc/device/authorize and /auth/oidc/device/identity/token
 */
export function oidcDeviceFlowIdentity(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: DeviceFlowEventDto;
    }>("/api/auth/oidc/device/identity", {
        ...opts
    }));
}
/**
 * Use POST /auth/oidc/device/authorize and /auth/oidc/device/token
 */
export function oidcDeviceFlow({ connectionType, connectionName }: {
    connectionType?: string;
    connectionName?: string;
} = {}, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: DeviceFlowEventDto;
    }>(`/api/auth/oidc/device${QS.query(QS.explode({
        connection_type: connectionType,
        connection_name: connectionName
    }))}`, {
        ...opts
    }));
}
export function createTicket(ticketCreateRequestDto: TicketCreateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: TicketCreateResponseDto;
    }>("/api/auth/ticket", oazapfts.json({
        ...opts,
        method: "POST",
        body: ticketCreateRequestDto
    })));
}
export function ticketCallback(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/auth/ticket/callback", {
        ...opts
    }));
}
export function getTicket(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: TicketDto;
    }>(`/api/auth/ticket/${encodeURIComponent(id)}`, {
        ...opts
    }));
}
export function getBilling(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BillingDto;
    }>("/api/billing", {
        ...opts
    }));
}
export function getBillingPricing(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BillingPricingDto;
    }>("/api/billing/pricing", {
        ...opts
    }));
}
export function getBillingUsage(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BillingUsageDto;
    }>("/api/billing/usage", {
        ...opts
    }));
}
export function getBillingCountries(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BillingCountriesDto;
    }>("/api/billing/countries", {
        ...opts
    }));
}
export function startBillingCheckout(billingCheckoutRequestDto: BillingCheckoutRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: BillingCheckoutDto;
    }>("/api/billing/checkout", oazapfts.json({
        ...opts,
        method: "POST",
        body: billingCheckoutRequestDto
    })));
}
export function createBillingSubscription(billingPaymentRequestDto: BillingPaymentRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BillingPaymentDto;
    }>("/api/billing/subscription", oazapfts.json({
        ...opts,
        method: "POST",
        body: billingPaymentRequestDto
    })));
}
export function confirmBillingSubscription(billingPaymentFinishRequestDto: BillingPaymentFinishRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BillingPaymentDto;
    }>("/api/billing/subscription/confirm", oazapfts.json({
        ...opts,
        method: "POST",
        body: billingPaymentFinishRequestDto
    })));
}
export function openBillingPortal(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: BillingRedirectDto;
    }>("/api/billing/portal", {
        ...opts,
        method: "POST"
    }));
}
export function startBillingPaymentMethod(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: BillingPaymentMethodDto;
    }>("/api/billing/payment-method/start", {
        ...opts,
        method: "POST"
    }));
}
export function replaceBillingPaymentMethod(billingPaymentMethodReplaceRequestDto: BillingPaymentMethodReplaceRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BillingPaymentMethodResultDto;
    }>("/api/billing/payment-method/replace", oazapfts.json({
        ...opts,
        method: "POST",
        body: billingPaymentMethodReplaceRequestDto
    })));
}
export function finishBillingPaymentMethod(billingPaymentMethodFinishRequestDto: BillingPaymentMethodFinishRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BillingPaymentMethodResultDto;
    }>("/api/billing/payment-method/finish", oazapfts.json({
        ...opts,
        method: "POST",
        body: billingPaymentMethodFinishRequestDto
    })));
}
export function confirmBillingIp(token: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/billing/ip-confirmation${QS.query(QS.explode({
        token
    }))}`, {
        ...opts,
        method: "POST"
    }));
}
export function retryBillingPayment(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BillingDto;
    }>("/api/billing/payment/retry", {
        ...opts,
        method: "POST"
    }));
}
export function cancelBillingSubscription(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/billing/subscription/cancel", {
        ...opts,
        method: "POST"
    }));
}
export function resumeBillingSubscription(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/billing/subscription/resume", {
        ...opts,
        method: "POST"
    }));
}
export function getMeta(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: MetaResponseDto;
    }>("/api/meta", {
        ...opts
    }));
}
export function listConnections(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: ConnectionListResponseDto;
    }>("/api/connections", {
        ...opts
    }));
}
export function createConnection(connectionCreateRequestDto: ConnectionCreateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: ConnectionResponseDto;
    }>("/api/connections", oazapfts.json({
        ...opts,
        method: "POST",
        body: connectionCreateRequestDto
    })));
}
export function updateConnection(id: string, connectionUpdateRequestDto: ConnectionUpdateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/connections/${encodeURIComponent(id)}`, oazapfts.json({
        ...opts,
        method: "PATCH",
        body: connectionUpdateRequestDto
    })));
}
export function deleteConnection(id: string, { force }: {
    force?: boolean;
} = {}, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/connections/${encodeURIComponent(id)}${QS.query(QS.explode({
        force
    }))}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function deleteConnectionWithBackups(id: string, ticketId: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/connections/${encodeURIComponent(id)}/with-backups${QS.query(QS.explode({
        ticketId
    }))}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function adoptRepositories(id: string, connectionAdoptRequestDto: ConnectionAdoptRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/connections/${encodeURIComponent(id)}/adopt`, oazapfts.json({
        ...opts,
        method: "POST",
        body: connectionAdoptRequestDto
    })));
}
export function getFamily(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: FamilyResponseDto;
    }>("/api/family", {
        ...opts
    }));
}
export function createFamilyInvite(familyInviteCreateRequestDto: FamilyInviteCreateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: FamilyInviteCreateResponseDto;
    }>("/api/family/invites", oazapfts.json({
        ...opts,
        method: "POST",
        body: familyInviteCreateRequestDto
    })));
}
export function revokeFamilyInvite(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/family/invites/${encodeURIComponent(id)}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function getFamilyInvitePreview(token: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: FamilyInvitePreviewDto;
    }>(`/api/family/join${QS.query(QS.explode({
        token
    }))}`, {
        ...opts
    }));
}
export function joinFamily(familyJoinRequestDto: FamilyJoinRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/family/join", oazapfts.json({
        ...opts,
        method: "POST",
        body: familyJoinRequestDto
    })));
}
export function removeFamilyMember(userId: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/family/members/${encodeURIComponent(userId)}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function leaveFamily(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/family/leave", {
        ...opts,
        method: "POST"
    }));
}
export function getDiscordInvite(code: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: DiscordInviteResponseDto;
    }>(`/api/discord/invites/${encodeURIComponent(code)}`, {
        ...opts
    }));
}
export function getDiscordLinkRequest(code: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: DiscordLinkRequestResponseDto;
    }>(`/api/discord/link-requests/${encodeURIComponent(code)}`, {
        ...opts
    }));
}
export function confirmDiscordLinkRequest(code: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/discord/link-requests/${encodeURIComponent(code)}/confirm`, {
        ...opts,
        method: "POST"
    }));
}
export function submitMetricBackupStart(repositoryId: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/metrics/submit/${encodeURIComponent(repositoryId)}/backup/start`, {
        ...opts,
        method: "POST"
    }));
}
export function submitMetricBackupEnd(repositoryId: string, submitBackupEndRequestDto: SubmitBackupEndRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/metrics/submit/${encodeURIComponent(repositoryId)}/backup/end`, oazapfts.json({
        ...opts,
        method: "POST",
        body: submitBackupEndRequestDto
    })));
}
export function submitMetricRepositorySize(repositoryId: string, submitUpdateSizeRequestDto: SubmitUpdateSizeRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/metrics/submit/${encodeURIComponent(repositoryId)}/size`, oazapfts.json({
        ...opts,
        method: "PATCH",
        body: submitUpdateSizeRequestDto
    })));
}
export function submitStructuredLog(submitStructuredLogRequestDto: SubmitStructuredLogRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/metrics/submit/log", oazapfts.json({
        ...opts,
        method: "POST",
        body: submitStructuredLogRequestDto
    })));
}
export function listMetricsHistory(repositoryId: string, { cursor, limit }: {
    cursor?: string;
    limit?: string;
} = {}, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: RepositoryMetricsHistoryListResponseDto;
    }>(`/api/metrics/${encodeURIComponent(repositoryId)}/history${QS.query(QS.explode({
        cursor,
        limit
    }))}`, {
        ...opts
    }));
}
export function getBackupNotifications(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BackupNotificationSettingsDto;
    }>("/api/notifications/backups", {
        ...opts
    }));
}
export function updateBackupNotificationDefaults(backupNotificationPreferencesUpdateDto: BackupNotificationPreferencesUpdateDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BackupNotificationSettingsDto;
    }>("/api/notifications/backups/defaults", oazapfts.json({
        ...opts,
        method: "PUT",
        body: backupNotificationPreferencesUpdateDto
    })));
}
export function updateConnectionBackupNotifications(connectionId: string, backupNotificationPreferencesUpdateDto: BackupNotificationPreferencesUpdateDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BackupNotificationSettingsDto;
    }>(`/api/notifications/backups/connections/${encodeURIComponent(connectionId)}`, oazapfts.json({
        ...opts,
        method: "PUT",
        body: backupNotificationPreferencesUpdateDto
    })));
}
export function resetConnectionBackupNotifications(connectionId: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BackupNotificationSettingsDto;
    }>(`/api/notifications/backups/connections/${encodeURIComponent(connectionId)}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function createRepository(repositoryCreateRequestDto: RepositoryCreateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: RepositoryCreateResponseDto;
    }>("/api/repository", oazapfts.json({
        ...opts,
        method: "POST",
        body: repositoryCreateRequestDto
    })));
}
export function getRepositories(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: RepositoryListResponseDto;
    }>("/api/repository", {
        ...opts
    }));
}
export function getRepository(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: RepositoryGetResponseDto;
    }>(`/api/repository/${encodeURIComponent(id)}`, {
        ...opts
    }));
}
export function updateRepository(id: string, repositoryUpdateRequestDto: RepositoryUpdateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: RepositoryUpdateResponseDto;
    }>(`/api/repository/${encodeURIComponent(id)}`, oazapfts.json({
        ...opts,
        method: "PATCH",
        body: repositoryUpdateRequestDto
    })));
}
export function deleteRepository(id: string, ticketId: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/repository/${encodeURIComponent(id)}${QS.query(QS.explode({
        ticketId
    }))}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function updateRepositorySchedule(id: string, repositoryScheduleRequestDto: RepositoryScheduleRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/repository/${encodeURIComponent(id)}/schedule`, oazapfts.json({
        ...opts,
        method: "PUT",
        body: repositoryScheduleRequestDto
    })));
}
export function createResticUrl(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: RepositoryCreateResticUrlDto;
    }>(`/api/repository/${encodeURIComponent(id)}/restic`, {
        ...opts,
        method: "POST"
    }));
}
export function disableWorm(id: string, ticketId: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/repository/${encodeURIComponent(id)}/worm${QS.query(QS.explode({
        ticketId
    }))}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function createSupportLogSession(supportLogSessionCreateRequestDto: SupportLogSessionCreateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: SupportLogSessionTokenDto;
    }>("/api/support-logs/sessions", oazapfts.json({
        ...opts,
        method: "POST",
        body: supportLogSessionCreateRequestDto
    })));
}
export function refreshSupportLogSessionToken(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: SupportLogSessionTokenDto;
    }>(`/api/support-logs/sessions/${encodeURIComponent(id)}/token`, {
        ...opts,
        method: "POST"
    }));
}
export function getTestingGroupInvitePreview(token: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: TestingGroupInvitePreviewDto;
    }>(`/api/testing-groups/join${QS.query(QS.explode({
        token
    }))}`, {
        ...opts
    }));
}
export function joinTestingGroup(testingGroupJoinRequestDto: TestingGroupJoinRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: TestingGroupJoinResponseDto;
    }>("/api/testing-groups/join", oazapfts.json({
        ...opts,
        method: "POST",
        body: testingGroupJoinRequestDto
    })));
}
export function listAnnouncements(app: AnnouncementApp, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: AnnouncementListDto;
    }>(`/api/announcements${QS.query(QS.explode({
        app
    }))}`, {
        ...opts
    }));
}
export function openUnsubscribePage(token: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/email/unsubscribe${QS.query(QS.explode({
        token
    }))}`, {
        ...opts
    }));
}
export function unsubscribeEmail(token: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/email/unsubscribe${QS.query(QS.explode({
        token
    }))}`, {
        ...opts,
        method: "POST"
    }));
}
export function resubscribeEmail(token: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/email/resubscribe${QS.query(QS.explode({
        token
    }))}`, {
        ...opts,
        method: "POST"
    }));
}
export function getEmailSubscription(token: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: EmailSubscriptionDto;
    }>(`/api/email/subscription${QS.query(QS.explode({
        token
    }))}`, {
        ...opts
    }));
}
export function listSessions(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: UserSessionListResponseDto;
    }>("/api/sessions", {
        ...opts
    }));
}
export function revokeOtherWebSessions(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: UserSessionRevokeOthersResponseDto;
    }>("/api/sessions/others", {
        ...opts,
        method: "DELETE"
    }));
}
export function revokeSession(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/sessions/${encodeURIComponent(id)}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function listApiTokens(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: ApiTokenListResponseDto;
    }>("/api/api-tokens", {
        ...opts
    }));
}
export function createApiToken(apiTokenCreateRequestDto: ApiTokenCreateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: ApiTokenCreateResponseDto;
    }>("/api/api-tokens", oazapfts.json({
        ...opts,
        method: "POST",
        body: apiTokenCreateRequestDto
    })));
}
export function updateApiToken(id: string, apiTokenUpdateRequestDto: ApiTokenUpdateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: ApiTokenDto;
    }>(`/api/api-tokens/${encodeURIComponent(id)}`, oazapfts.json({
        ...opts,
        method: "PATCH",
        body: apiTokenUpdateRequestDto
    })));
}
export function revokeApiToken(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/api-tokens/${encodeURIComponent(id)}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function rotateApiToken(id: string, apiTokenRotateRequestDto: ApiTokenRotateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: ApiTokenCreateResponseDto;
    }>(`/api/api-tokens/${encodeURIComponent(id)}/rotate`, oazapfts.json({
        ...opts,
        method: "POST",
        body: apiTokenRotateRequestDto
    })));
}
export function listWebhookEndpoints(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: WebhookEndpointListResponseDto;
    }>("/api/notifications/webhooks", {
        ...opts
    }));
}
export function createWebhookEndpoint(webhookEndpointCreateRequestDto: WebhookEndpointCreateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: WebhookEndpointSecretResponseDto;
    }>("/api/notifications/webhooks", oazapfts.json({
        ...opts,
        method: "POST",
        body: webhookEndpointCreateRequestDto
    })));
}
export function updateWebhookEndpoint(id: string, webhookEndpointUpdateRequestDto: WebhookEndpointUpdateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: WebhookEndpointDto;
    }>(`/api/notifications/webhooks/${encodeURIComponent(id)}`, oazapfts.json({
        ...opts,
        method: "PATCH",
        body: webhookEndpointUpdateRequestDto
    })));
}
export function deleteWebhookEndpoint(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/notifications/webhooks/${encodeURIComponent(id)}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function rotateWebhookEndpointSecret(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: WebhookEndpointSecretResponseDto;
    }>(`/api/notifications/webhooks/${encodeURIComponent(id)}/rotate-secret`, {
        ...opts,
        method: "POST"
    }));
}
export function sendWebhookTest(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: WebhookDeliveryDto;
    }>(`/api/notifications/webhooks/${encodeURIComponent(id)}/test`, {
        ...opts,
        method: "POST"
    }));
}
export function listWebhookDeliveries(id: string, { cursor, limit }: {
    cursor?: string;
    limit?: string;
} = {}, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: WebhookDeliveryListResponseDto;
    }>(`/api/notifications/webhooks/${encodeURIComponent(id)}/deliveries${QS.query(QS.explode({
        cursor,
        limit
    }))}`, {
        ...opts
    }));
}
