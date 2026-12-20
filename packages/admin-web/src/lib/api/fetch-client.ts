/**
 * yucca-admin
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
export type ImportQueueDto = {
    paused: boolean;
    recovering: boolean;
    emergencyStopId: string | null;
    workerDrain: boolean;
    workerSeenAt: string | null;
    cluster: string | null;
    nodes: {
        node: string;
        seenAt: string;
    }[];
    counts: {
        [key: string]: number;
    };
    scanning: number;
    hasMore: boolean;
    jobs: {
        id: string;
        userId: string;
        email: string;
        provider: string;
        state: "queued" | "preparing" | "copying" | "verifying" | "billing" | "access" | "paused" | "cleanup" | "ready" | "cancelled" | "failed";
        reason: string | null;
        attempts: number;
        node: string | null;
        updatedAt: string;
        progressAt: string;
        bytes: number;
        transferred: number;
        count: number;
        cursor: number;
        expiresAt: string;
    }[];
    actions: {
        jobId: string | null;
        userId: string | null;
        action: string;
        reason: string;
        limitTB: number | null;
        staffSub: string;
        at: string;
    }[];
};
export type ImportLimitDto = {
    limitTB: number;
    defaultLimitTB: number;
    lastChange: {
        staffSub: string;
        reason: string;
        at: string;
    } | null;
};
export type ChangeImportLimitDto = {
    limitTB: number;
    reason: string;
};
export type ImportControlDto = {
    action: "pause" | "resume" | "cancel";
    reason: string;
};
export type ImportEmergencyDto = {
    reason: string;
};
export type ImportDrainDto = {
    drain: boolean;
    reason: string;
};
export type AuthDto = {
    sub: string;
    email?: string;
    name?: string;
};
export type CliTokenRequestDto = {
    /** One-time code delivered to the loopback redirect */
    code: string;
    /** Plaintext verifier whose S256 hash was sent as code_challenge on /auth/cli/login */
    codeVerifier: string;
};
export type CliTokenResponseDto = {
    /** Session JWT for Authorization: Bearer */
    accessToken: string;
    /** Session expiry, ISO 8601 */
    expiresAt: string;
    sub: string;
};
export type BillingSubscriptionCountsDto = {
    /** Open subscriptions whose first payment has not completed */
    "new": number;
    active: number;
    /** Active subscriptions in their grace period after a failed payment */
    pastDue: number;
    inactive: number;
    /** Inactive because a payment failed */
    paused: number;
    /** Open subscriptions scheduled to cancel */
    cancelling: number;
    endedRecently: number;
};
export type BillingCurrencyTotalsDto = {
    currency: string;
    /** Usage so far in open periods, minimums applied, in minor units */
    currentPeriodEstimate: number;
    outstanding: number;
    outstandingCount: number;
    paidRecently: number;
};
export type BillingOutstandingStatementDto = {
    /** Null once the user is deleted */
    userId: string | null;
    email: string | null;
    providerInvoiceId: string;
    status: string;
    periodStart: string;
    periodEnd: string;
    amount: number;
    currency: string;
    documentUrl: string | null;
    paymentFailedAt: string | null;
};
export type BillingPaymentFailureDto = {
    /** Null once the user is deleted */
    userId: string | null;
    email: string | null;
    subscriptionId: string;
    status: "new" | "active" | "inactive";
    inactiveReason: ("payment_failed" | "cancelled" | null) | null;
    currency: string;
    paymentFailedAt: string | null;
    /** When backups pause unless the payment succeeds */
    pausesAt: string | null;
    inactiveSince: string | null;
};
export type BillingUnreportedUsageDto = {
    /** Null once the user is deleted */
    userId: string | null;
    email: string | null;
    subscriptionId: string;
    status: "new" | "active" | "inactive";
    inactiveReason: ("payment_failed" | "cancelled" | null) | null;
    currency: string;
    days: number;
    oldestDay: string;
    reportAttempts: number;
    lastReportError: string | null;
};
export type BillingMeteringDto = {
    staleAfterDays: number;
    unreportedDays: number;
    staleDays: number;
    failingDays: number;
    oldestUnreportedDay: string | null;
    subscriptions: {
        /** Matching rows, of which at most the first page is listed */
        total: number;
        items: BillingUnreportedUsageDto[];
    };
};
export type BillingCarriedOverDto = {
    /** Null once the user is deleted */
    userId: string | null;
    email: string | null;
    subscriptionId: string;
    status: "new" | "active" | "inactive";
    inactiveReason: ("payment_failed" | "cancelled" | null) | null;
    currency: string;
    /** Periods the balance has been carried */
    periods: number;
    megabyteMonths: number;
    amount: number;
    currentPeriodEnd: string;
};
export type BillingPeriodDto = {
    /** Null once the user is deleted */
    userId: string | null;
    email: string | null;
    subscriptionId: string;
    status: "new" | "active" | "inactive";
    inactiveReason: ("payment_failed" | "cancelled" | null) | null;
    currency: string;
    currentPeriodEnd: string;
    cancelAt: string | null;
    endedAt: string | null;
};
export type BillingRetentionDto = {
    /** Null once the user is deleted */
    userId: string | null;
    email: string | null;
    subscriptionId: string;
    status: "new" | "active" | "inactive";
    inactiveReason: ("payment_failed" | "cancelled" | null) | null;
    currency: string;
    stoppedAt: string;
    keptUntil: string;
    deletedBy: string;
    lastNotice: {
        kind: "allowance_exceeded" | "enabled" | "reminder" | "payment_failed" | "payment_paused" | "cancellation_scheduled" | "cancellation_ended";
        createdAt: string;
    } | null;
};
export type BillingNoticeDto = {
    /** Null once the user is deleted */
    userId: string | null;
    email: string | null;
    id: string;
    kind: "allowance_exceeded" | "enabled" | "reminder" | "payment_failed" | "payment_paused" | "cancellation_scheduled" | "cancellation_ended";
    createdAt: string;
};
export type BillingOverviewDto = {
    generatedAt: string;
    /** Window of the "recently" figures */
    recentDays: number;
    subscriptions: BillingSubscriptionCountsDto;
    customers: number;
    /** Users with a storage allowance through their current payer */
    entitledUsers: number;
    currencies: BillingCurrencyTotalsDto[];
    outstanding: {
        /** Matching rows, of which at most the first page is listed */
        total: number;
        items: BillingOutstandingStatementDto[];
    };
    paymentFailures: {
        /** Matching rows, of which at most the first page is listed */
        total: number;
        items: BillingPaymentFailureDto[];
    };
    metering: BillingMeteringDto;
    carriedOver: {
        /** Matching rows, of which at most the first page is listed */
        total: number;
        items: BillingCarriedOverDto[];
    };
    renewals: {
        /** Matching rows, of which at most the first page is listed */
        total: number;
        items: BillingPeriodDto[];
    };
    cancellations: {
        /** Matching rows, of which at most the first page is listed */
        total: number;
        items: BillingPeriodDto[];
    };
    retention: {
        /** Matching rows, of which at most the first page is listed */
        total: number;
        items: BillingRetentionDto[];
    };
    notices: {
        counts: {
            kind: "allowance_exceeded" | "enabled" | "reminder" | "payment_failed" | "payment_paused" | "cancellation_scheduled" | "cancellation_ended";
            count: number;
        }[];
        recent: {
            /** Matching rows, of which at most the first page is listed */
            total: number;
            items: BillingNoticeDto[];
        };
    };
};
export type BillingPaymentFailureDetailDto = {
    subscriptionId: string;
    amountDue: number;
    currency: string;
    reason: string | null;
    card: {
        brand: string;
        last4: string;
    } | null;
    needsAuthentication: boolean;
    paymentUrl: string | null;
};
export type BillingPaymentFailureDetailsDto = {
    /** False when the provider is not configured, so nothing was looked up */
    enabled: boolean;
    /** Subscriptions whose details the provider failed to return */
    unavailable: number;
    items: BillingPaymentFailureDetailDto[];
};
export type BillingEntitlementDto = {
    id: string;
    userId: string | null;
    email: string | null;
    domain: string | null;
    freeGigabytes: number | null;
    requiresSubscription: boolean;
    keepMinimum: boolean;
    /** Null when it never ends */
    endsAt: string | null;
    revokedAt: string | null;
    revokedBy: string | null;
    reason: string;
    createdBy: string;
    createdAt: string;
};
export type BillingEntitlementListDto = {
    entitlements: BillingEntitlementDto[];
};
export type BillingDomainEntitlementCreateDto = {
    /** Only discount storage while the payer is subscribed. Defaults to false. */
    requiresSubscription?: boolean;
    /** Keep the base plan charge and add this storage to the plan. Requires a subscription. */
    keepMinimum?: boolean;
    /** When storage stops being free; null keeps it free forever */
    endsAt: string | null;
    reason: string;
    domain: string;
};
export type StorageOfferDto = {
    name: string;
    freeGigabytes: number;
    requiresSubscription: boolean;
    keepMinimum: boolean;
    endsAt: string | null;
    roleIds: string[];
    discordUserIds: string[];
    emailTemplate: ("generic" | "thank_you" | null) | null;
    id: string;
    createdAt: string;
    createdBy: string;
    closedAt: string | null;
    closedBy: string | null;
    claimCount: number;
};
export type StorageOfferListDto = {
    offers: StorageOfferDto[];
};
export type StorageOfferCreateDto = {
    name: string;
    freeGigabytes: number;
    requiresSubscription: boolean;
    keepMinimum: boolean;
    endsAt: string | null;
    roleIds: string[];
    discordUserIds: string[];
    emailTemplate: ("generic" | "thank_you" | null) | null;
};
export type StorageOfferClaimsDto = {
    claims: {
        entitlementId: string | null;
        userId: string | null;
        email: string | null;
        discordUserId: string;
        claimedAt: string;
        revokedAt: string | null;
        storedBytes: number | null;
    }[];
};
export type UserSortField = "createdAt" | "email";
export type SortOrder = "asc" | "desc";
export type UserDto = {
    id: string;
    sub: string;
    name: string;
    email: string;
    disabled: boolean;
    createdAt: string;
};
export type UserListResponseDto = {
    items: UserDto[];
    nextCursor: string | null;
};
export type UserDiscordLinkDto = {
    discordUserId: string;
    discordUsername: string;
    createdAt: string;
};
export type UserGetResponseDto = {
    user: UserDto;
    discordLink: (UserDiscordLinkDto) | null;
};
export type UserUpdateRequestDto = {
    disabled?: boolean;
};
export type UserUpdateResponseDto = {
    user: UserDto;
};
export type UserDiscordLinkRequestDto = {
    discordUserId: string;
    discordUsername?: string;
};
export type SessionDto = {
    id: string;
    userId: string;
};
export type SessionListResponseDto = {
    items: SessionDto[];
};
export type FeatureOverrideDto = {
    flag: string;
    value: boolean;
    setBy: string;
    reason: string | null;
    updatedAt: string;
};
export type UserTestingGroupDto = {
    id: string;
    name: string;
    /** Registered flags this group turns on */
    grantedFlags: string[];
};
export type UserFeaturesResponseDto = {
    /** Resolved flags: override, else on when a testing group grants it, else registry default */
    features: {
        [key: string]: boolean;
    };
    overrides: FeatureOverrideDto[];
    testingGroups: UserTestingGroupDto[];
};
export type FeatureOverrideSetRequestDto = {
    value: boolean;
    reason?: string;
};
export type ConnectionAdminDto = {
    id: string;
    userId: string;
    /** immich | standalone | restic | macos | windows | linux */
    "type": string;
    /** User-facing label; the user can rename it. */
    name: string;
    /** Instance identifier the client sent at device login (e.g. a hostname); never changes. */
    clientName: string;
    createdAt: string;
    lastSeenAt: string | null;
};
export type ConnectionListResponseDto = {
    connections: ConnectionAdminDto[];
};
export type UserBillingResponseDto = {
    billing: {
        provider: "stripe" | "fake";
        providerCustomerId: string;
        subscription: {
            status: "new" | "active" | "inactive";
            route: "provider_merchant" | "self_managed";
            currentPeriodEnd: string;
            cancelAt: string | null;
            endedAt: string | null;
        } | null;
        usage: {
            day: string;
            megabyteMonths: number;
            reportedAt: string | null;
            reportAttempts: number;
            lastReportError: string | null;
        }[];
        statements: {
            providerInvoiceId: string;
            status: string;
            total: number;
            currency: string;
            periodEnd: string;
        }[];
        statusChanges: {
            id: string;
            toStatus: "new" | "active" | "inactive";
            reason: string;
            changedAt: string;
        }[];
        providerEvents: {
            providerEventId: string;
            "type": string;
            occurredAt: string;
        }[];
    } | null;
};
export type UserBillingReasonDto = {
    reason: string;
};
export type UserBillingProviderUrlDto = {
    url: string;
};
export type UserBillingCancelDto = {
    reason: string;
    /** End now instead of at the end of the period */
    immediately: boolean;
};
export type UserBillingEntitlementsDto = {
    /** When present, the family owner's grants determine current storage. */
    familyOwnerId?: string;
    /** This user's largest eligible free storage allowance, if any */
    current: {
        endsAt: string | null;
        freeGigabytes?: number;
        overQuota?: boolean;
        requiresSubscription?: boolean;
        keepMinimum?: boolean;
        minimumWaivedGigabytes?: number;
        minimumWaivedUntil?: string;
    } | null;
    /** This user's own entitlements and their domain's */
    entitlements: BillingEntitlementDto[];
};
export type UserBillingEntitlementCreateDto = {
    /** Only discount storage while the payer is subscribed. Defaults to false. */
    requiresSubscription?: boolean;
    /** Keep the base plan charge and add this storage to the plan. Requires a subscription. */
    keepMinimum?: boolean;
    /** When storage stops being free; null keeps it free forever */
    endsAt: string | null;
    reason: string;
    /** Send this message to the user. Omit to grant silently. */
    emailTemplate?: "generic" | "thank_you";
    /** Whole GB of free storage. Omit for unlimited storage. */
    freeGigabytes?: number;
};
export type UserBillingEntitlementCreatedDto = {
    id: string;
    userId: string | null;
    email: string | null;
    domain: string | null;
    freeGigabytes: number | null;
    requiresSubscription: boolean;
    keepMinimum: boolean;
    /** Null when it never ends */
    endsAt: string | null;
    revokedAt: string | null;
    revokedBy: string | null;
    reason: string;
    createdBy: string;
    createdAt: string;
    /** Outcome of the requested email. Omitted for silent grants. */
    emailStatus?: "queued" | "skipped" | "failed";
};
export type FamilyMemberAdminDto = {
    userId: string;
    name: string;
    email: string;
    joinedAt: string;
    isOwner: boolean;
};
export type FamilyInviteAdminDto = {
    id: string;
    email: string;
    createdAt: string;
    expiresAt: string;
};
export type FamilyAdminDto = {
    /** Billing account id */
    id: string;
    ownerId: string;
    members: FamilyMemberAdminDto[];
    invites: FamilyInviteAdminDto[];
};
export type UserFamilyResponseDto = {
    /** Null when the user has no billing account membership */
    family: (FamilyAdminDto) | null;
    rejoinAvailableAt: string | null;
};
export type UserFamilyLiftWaitRequestDto = {
    reason: string;
};
export type SupportLogSessionAdminDto = {
    /** The support code shown to the user; search VictoriaLogs for support_session:<id> */
    id: string;
    userId: string;
    connectionId: string | null;
    jobId: string;
    jobName: string;
    includesPaths: boolean;
    clientVersion: string | null;
    lineCount: number;
    byteCount: number;
    batchCount: number;
    droppedLineCount: number;
    createdAt: string;
    lastBatchAt: string | null;
    finishedAt: string | null;
};
export type SupportLogSessionListResponseDto = {
    sessions: SupportLogSessionAdminDto[];
};
export type RepositorySortField = "name" | "size" | "lastBackup";
export type RepositoryOwnerDto = {
    id: string;
    name: string;
    email: string;
    disabled: boolean;
};
export type BackupStatus = "incomplete" | "complete" | "warn" | "failed" | "cancelled" | "skipped";
export type RepositoryMetricsDto = {
    sizeBytes: number;
    lastStarted: string | null;
    lastBackup: string | null;
    lastBackupStatus: (BackupStatus) | null;
    lastBackupDuration: number | null;
};
export type RepositoryAdminDto = {
    id: string;
    name: string;
    worm: boolean;
    /** Stable internal site code */
    siteCode: string;
    /** Stable, globally unique internal storage cluster code */
    storageClusterCode: string;
    connectionId: string;
    connectionType: string;
    user: RepositoryOwnerDto;
    metrics: RepositoryMetricsDto;
};
export type RepositoryListResponseDto = {
    items: RepositoryAdminDto[];
    nextCursor: string | null;
};
export type RepositoryCreateRequestDto = {
    name: string;
    /** Owner; defaults to the admin service user */
    userId?: string;
    worm?: boolean;
    /** Internal site code to place the repository in; defaults to the topology default site */
    site?: string;
    /** Connection type for the owning connection; defaults to 'restic' (manual use) */
    connectionType?: "immich" | "standalone" | "restic" | "macos" | "windows" | "linux";
};
export type RepositoryCreateResponseDto = {
    repository: RepositoryAdminDto;
};
export type RepositoryGetResponseDto = {
    repository: RepositoryAdminDto;
};
export type RepositoryUpdateRequestDto = {
    name?: string;
    worm?: boolean;
};
export type RepositoryUpdateResponseDto = {
    repository: RepositoryAdminDto;
};
export type RepositoryUrlResponseDto = {
    url: string;
};
export type AllowlistEntryDto = {
    id: string;
    email: string | null;
    inviteCode: string;
    invited: boolean;
    inviteUsed: boolean;
    inviteUsedAt: string | null;
    inviteEmailSentAt: string | null;
    createdAt: string;
};
export type AllowlistListResponseDto = {
    items: AllowlistEntryDto[];
    nextCursor: string | null;
};
export type AllowlistAddRequestDto = {
    email: string;
    /** Stage the entry without allowing login yet */
    staged?: boolean;
};
export type AllowlistEntryResponseDto = {
    entry: AllowlistEntryDto;
};
export type AllowlistInviteRequestDto = {
    emails: string[];
};
export type AllowlistEntriesResponseDto = {
    items: AllowlistEntryDto[];
};
export type AllowlistInviteBatchRequestDto = {
    count: number;
};
export type ColumboInvestigateRequestDto = {
    userId: string;
    prompt: string;
};
export type ColumboInvestigationDto = {
    id: string;
    status: "running" | "done" | "failed";
    note: string | null;
    queries: string[];
    error: string | null;
    toolCalls: number;
    promptTokens: number;
    completionTokens: number;
};
export type DiscordInviteBatchDto = {
    id: string;
    guildId: string;
    channelId: string;
    messageId: string | null;
    maxClaims: number;
    claimed: number;
    used: number;
    createdByDiscordUserId: string;
    cancelledAt: string | null;
    createdAt: string;
};
export type DiscordInviteBatchListResponseDto = {
    items: DiscordInviteBatchDto[];
};
export type DiscordInviteBatchCancelResponseDto = {
    batch: DiscordInviteBatchDto;
    /** Unredeemed claims deleted by --revoke-unused */
    revokedClaims: number;
};
export type DiscordInviteClaimDto = {
    id: string;
    discordUserId: string;
    discordUsername: string | null;
    batchId: string | null;
    inviteUsed: boolean;
    inviteUsedAt: string | null;
    createdAt: string;
};
export type DiscordInviteClaimListResponseDto = {
    items: DiscordInviteClaimDto[];
};
export type InviteCodeDto = {
    id: string;
    name: string;
    code: string;
    inviteUrl: string;
    maxUses: number | null;
    uses: number;
    expiresAt: string | null;
    revokedAt: string | null;
    createdAt: string;
};
export type InviteCodeListResponseDto = {
    items: InviteCodeDto[];
};
export type InviteCodeCreateRequestDto = {
    name: string;
    /** Custom code (6–32 letters, digits or dashes); generated when omitted */
    code?: string;
    /** Unlimited when omitted */
    maxUses?: number;
    /** Never expires when omitted */
    expiresAt?: string;
};
export type InviteCodeResponseDto = {
    inviteCode: InviteCodeDto;
};
export type InviteCodeRedemptionDto = {
    /** Null once the account is deleted; the use still counts */
    userId: string | null;
    email: string | null;
    createdAt: string;
};
export type InviteCodeGetResponseDto = {
    inviteCode: InviteCodeDto;
    redemptions: InviteCodeRedemptionDto[];
};
export type SettingsValueDto = {
    restic_pack_size_mib?: number;
    /** Client-evaluated expression: integers, cores, min, max, + - * / */
    connections_math?: string;
};
export type SettingsEntryDto = {
    /** 'global', 'site:<code>' or 'cluster:<code>' */
    scope: string;
    value: SettingsValueDto;
    updatedAt: string;
};
export type SettingsListResponseDto = {
    settings: SettingsEntryDto[];
};
export type SettingsEntryResponseDto = {
    entry: SettingsEntryDto;
};
export type FeatureFlagDefDto = {
    key: string;
    /** Registry default when no override exists */
    "default": boolean;
    /** experimental | beta | ga | retired */
    stage: string;
    description: string;
    since: string;
    /** Number of users with an override for this flag */
    overrides: number;
};
export type FeatureFlagListResponseDto = {
    flags: FeatureFlagDefDto[];
};
export type FeatureUserDto = {
    userId: string;
    email: string;
    value: boolean;
    setBy: string;
    reason: string | null;
    updatedAt: string;
};
export type FeatureUsersResponseDto = {
    items: FeatureUserDto[];
};
export type FeatureEnableBatchRequestDto = {
    /** Enable for this many not-yet-overridden users, oldest first */
    count: number;
};
export type FeatureEnableBatchResponseDto = {
    enabled: FeatureUserDto[];
};
export type TestingGroupDto = {
    id: string;
    name: string;
    description: string | null;
    /** Grants every flag at this stage or a riper one */
    stage: ("experimental" | "beta" | "ga" | null) | null;
    /** Flags granted on top of the stage */
    flags: string[];
    /** Registered flags the group turns on right now */
    grantedFlags: string[];
    /** Members with a linked Discord account get the tester role */
    discordTesterRole: boolean;
    memberCount: number;
    createdAt: string;
    updatedAt: string;
};
export type TestingGroupListResponseDto = {
    items: TestingGroupDto[];
};
export type TestingGroupCreateRequestDto = {
    name: string;
    description?: string | null;
    stage?: ("experimental" | "beta" | "ga" | null) | null;
    flags?: string[];
    discordTesterRole?: boolean;
};
export type TestingGroupResponseDto = {
    group: TestingGroupDto;
};
export type TestingGroupMemberDto = {
    userId: string;
    email: string;
    name: string;
    /** Admin sub, or invite-link when the user joined through a link */
    addedBy: string;
    inviteLinkId: string | null;
    inviteLinkLabel: string | null;
    createdAt: string;
};
export type TestingGroupInviteLinkDto = {
    id: string;
    label: string | null;
    inviteUrl: string;
    maxUses: number | null;
    uses: number;
    expiresAt: string | null;
    revokedAt: string | null;
    createdBy: string;
    createdAt: string;
};
export type TestingGroupGetResponseDto = {
    group: TestingGroupDto;
    members: TestingGroupMemberDto[];
    inviteLinks: TestingGroupInviteLinkDto[];
};
export type TestingGroupUpdateRequestDto = {
    name?: string;
    description?: string | null;
    stage?: ("experimental" | "beta" | "ga" | null) | null;
    flags?: string[];
    discordTesterRole?: boolean;
};
export type TestingGroupMembersAddRequestDto = {
    userIds: string[];
    /** Email each newly added member */
    notify: boolean;
};
export type TestingGroupMembersAddResponseDto = {
    /** User ids that were not members yet */
    added: string[];
    /** Newly added members the email reached */
    notified: number;
};
export type TestingGroupInviteLinkCreateRequestDto = {
    /** Internal note, e.g. where the link was shared */
    label?: string;
    /** Unlimited when omitted */
    maxUses?: number;
    /** Never expires when omitted */
    expiresAt?: string;
};
export type TestingGroupInviteLinkResponseDto = {
    inviteLink: TestingGroupInviteLinkDto;
};
export type AnnouncementSeverity = "info" | "success" | "warning" | "danger";
export type AnnouncementApp = "web" | "immich" | "standalone" | "macos" | "windows";
export type AdminAnnouncementDto = {
    id: string;
    title: string;
    body: string;
    severity: AnnouncementSeverity;
    dismissable: boolean;
    /** Also shown to visitors who are not signed in */
    showSignedOut: boolean;
    linkLabel: string | null;
    linkUrl: string | null;
    expiresAt: string;
    /** Apps that show it; every app when empty */
    apps: AnnouncementApp[];
    /** Users with a connection of one of these types; nobody is excluded when empty */
    connectionTypes: ("immich" | "standalone" | "restic" | "macos" | "windows" | "linux")[];
    /** Users with one of these flags resolved on; nobody is excluded when empty */
    featureFlags: string[];
    /** Members of one of these testing groups; nobody is excluded when empty */
    testingGroupIds: string[];
    createdBy: string;
    createdAt: string;
    updatedAt: string;
};
export type AnnouncementListResponseDto = {
    items: AdminAnnouncementDto[];
};
export type AnnouncementCreateRequestDto = {
    title: string;
    body: string;
    severity: AnnouncementSeverity;
    dismissable: boolean;
    showSignedOut?: boolean;
    linkLabel?: string | null;
    linkUrl?: string | null;
    expiresAt: string;
    /** Apps that show it; every app when empty */
    apps?: AnnouncementApp[];
    /** Users with a connection of one of these types; nobody is excluded when empty */
    connectionTypes?: ("immich" | "standalone" | "restic" | "macos" | "windows" | "linux")[];
    /** Users with one of these flags resolved on; nobody is excluded when empty */
    featureFlags?: string[];
    /** Members of one of these testing groups; nobody is excluded when empty */
    testingGroupIds?: string[];
};
export type AnnouncementResponseDto = {
    announcement: AdminAnnouncementDto;
};
export type AnnouncementUpdateRequestDto = {
    title?: string;
    body?: string;
    severity?: AnnouncementSeverity;
    dismissable?: boolean;
    showSignedOut?: boolean;
    linkLabel?: string | null;
    linkUrl?: string | null;
    expiresAt?: string;
    /** Apps that show it; every app when empty */
    apps?: AnnouncementApp[];
    /** Users with a connection of one of these types; nobody is excluded when empty */
    connectionTypes?: ("immich" | "standalone" | "restic" | "macos" | "windows" | "linux")[];
    /** Users with one of these flags resolved on; nobody is excluded when empty */
    featureFlags?: string[];
    /** Members of one of these testing groups; nobody is excluded when empty */
    testingGroupIds?: string[];
};
export type EmailCategory = "transactional" | "marketing";
export type EmailPreviewRequestDto = {
    subject: string;
    markdown: string;
    /** Inbox preview line; defaults to the subject */
    preview?: string;
    category?: EmailCategory;
    recipient?: {
        email: string;
        name: string;
    };
};
export type EmailPreviewResponseDto = {
    subject: string;
    html: string;
    text: string;
};
export type EmailTestRequestDto = {
    subject: string;
    markdown: string;
    /** Inbox preview line; defaults to the subject */
    preview?: string;
    category?: EmailCategory;
    to: string;
    name?: string;
};
export type EmailAudienceDto = {
    /** Every account */
    allUsers?: boolean;
    /** Include disabled accounts in the user segments (explicit userIds are always included) */
    includeDisabled?: boolean;
    userIds?: string[];
    /** Arbitrary addresses, with or without an account */
    emails?: string[];
    /** Users whose resolved flag is on */
    featureFlags?: string[];
    /** Users with a connection of type */
    connectionTypes?: ("immich" | "standalone" | "restic" | "macos" | "windows" | "linux")[];
    /** Allowlist entries with an email that have not signed up */
    allowlistPending?: boolean;
};
export type EmailAudienceRequestDto = {
    audience: EmailAudienceDto;
    category?: EmailCategory;
};
export type EmailRecipientDto = {
    email: string;
    name: string;
    userId: string | null;
    /** Unused allowlist invite code for this address, if any */
    inviteCode: string | null;
};
export type EmailAudienceResponseDto = {
    /** Recipients after suppressions */
    count: number;
    /** Addresses left out because they unsubscribed, complained or bounced */
    suppressedCount: number;
    /** Recipients with no unused allowlist invite; {{inviteCode}}/{{inviteUrl}} would be empty for them */
    withoutInviteCount: number;
    /** First recipients, sorted by email */
    sample: EmailRecipientDto[];
};
export type EmailCampaignDto = {
    id: string;
    category: (EmailCategory) | null;
    subject: string;
    markdown: string;
    preview: string | null;
    audience: {
        /** Every account */
        allUsers?: boolean;
        /** Include disabled accounts in the user segments (explicit userIds are always included) */
        includeDisabled?: boolean;
        userIds?: string[];
        /** Arbitrary addresses, with or without an account */
        emails?: string[];
        /** Users whose resolved flag is on */
        featureFlags?: string[];
        connectionTypes: string[];
        /** Allowlist entries with an email that have not signed up */
        allowlistPending?: boolean;
    };
    createdBy: string;
    recipientCount: number;
    pendingCount: number;
    sentCount: number;
    failedCount: number;
    suppressedCount: number;
    /** interrupted: the process stopped mid-send; retry resumes the pending recipients */
    status: "draft" | "scheduled" | "sending" | "interrupted" | "sent" | "partial";
    createdAt: string;
    updatedAt: string;
    scheduledAt: string | null;
    startedAt: string | null;
    completedAt: string | null;
};
export type EmailCampaignListResponseDto = {
    items: EmailCampaignDto[];
    nextCursor: string | null;
};
export type EmailCampaignCreateRequestDto = {
    subject: string;
    markdown: string;
    /** Inbox preview line; defaults to the subject */
    preview?: string;
    category: EmailCategory;
    audience: EmailAudienceDto;
    /** Recipient count the sender confirmed; the send is refused if the audience resolved differently */
    expectedRecipientCount: number;
    /** Send at this time instead of now; recipients are fixed when scheduling */
    scheduledAt?: string;
};
export type EmailCampaignResponseDto = {
    campaign: EmailCampaignDto;
};
export type EmailDraftRequestDto = {
    subject?: string;
    markdown?: string;
    preview?: string;
    category?: (EmailCategory) | null;
    audience: EmailAudienceDto;
};
export type EmailCampaignSendRequestDto = {
    /** Recipient count the sender confirmed; the send is refused if the audience resolved differently */
    expectedRecipientCount: number;
    /** Send at this time instead of now; recipients are fixed when scheduling */
    scheduledAt?: string;
};
export type EmailCampaignRecipientDto = {
    id: string;
    email: string;
    name: string;
    userId: string | null;
    status: "pending" | "sent" | "failed" | "suppressed";
    error: string | null;
    sentAt: string | null;
};
export type EmailCampaignRecipientListResponseDto = {
    items: EmailCampaignRecipientDto[];
    nextCursor: string | null;
};
export type EmailSuppressionDto = {
    id: string;
    email: string;
    reason: "unsubscribed" | "complained" | "bounced";
    source: string;
    detail: string | null;
    createdAt: string;
};
export type EmailSuppressionListResponseDto = {
    items: EmailSuppressionDto[];
    nextCursor: string | null;
};
export type EmailSuppressionCreateRequestDto = {
    email: string;
    reason?: "unsubscribed" | "complained" | "bounced";
    detail?: string;
};
export type EmailSuppressionResponseDto = {
    suppression: EmailSuppressionDto;
};
export type UserStatsDto = {
    total: number;
    disabled: number;
    createdLastWeek: number;
    createdLastMonth: number;
};
export type RepositoryTypeStatsDto = {
    connectionType: string;
    count: number;
    sizeBytes: number;
};
export type RepositoryStatsDto = {
    total: number;
    sizeBytes: number;
    byConnectionType: RepositoryTypeStatsDto[];
    siteCodes: string[];
};
export type StatsResponseDto = {
    users: UserStatsDto;
    repositories: RepositoryStatsDto;
};
export function getImportQueue({ userId, state, offset }: {
    userId?: string;
    state?: "queued" | "preparing" | "copying" | "verifying" | "billing" | "access" | "paused" | "cleanup" | "ready" | "cancelled" | "failed";
    offset?: number;
} = {}, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: ImportQueueDto;
    }>(`/api/import-operations${QS.query(QS.explode({
        userId,
        state,
        offset
    }))}`, {
        ...opts
    }));
}
export function getImportLimit(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: ImportLimitDto;
    }>(`/api/import-operations/users/${encodeURIComponent(id)}`, {
        ...opts
    }));
}
export function setImportLimit(id: string, changeImportLimitDto: ChangeImportLimitDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: ImportLimitDto;
    }>(`/api/import-operations/users/${encodeURIComponent(id)}`, oazapfts.json({
        ...opts,
        method: "PUT",
        body: changeImportLimitDto
    })));
}
export function controlImportJob(id: string, importControlDto: ImportControlDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/import-operations/jobs/${encodeURIComponent(id)}`, oazapfts.json({
        ...opts,
        method: "POST",
        body: importControlDto
    })));
}
export function emergencyStopImports(importEmergencyDto: ImportEmergencyDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/import-operations/stop", oazapfts.json({
        ...opts,
        method: "POST",
        body: importEmergencyDto
    })));
}
export function clearImportStop(id: string, importEmergencyDto: ImportEmergencyDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/import-operations/stops/${encodeURIComponent(id)}/clear`, oazapfts.json({
        ...opts,
        method: "POST",
        body: importEmergencyDto
    })));
}
export function drainImportQueue(importDrainDto: ImportDrainDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/import-operations/drain", oazapfts.json({
        ...opts,
        method: "PUT",
        body: importDrainDto
    })));
}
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
export function oidcAuthorize(codeChallenge: string, state: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/auth/oidc/login${QS.query(QS.explode({
        code_challenge: codeChallenge,
        state
    }))}`, {
        ...opts
    }));
}
export function cliLogin(port: number, state: string, codeChallenge: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/auth/cli/login${QS.query(QS.explode({
        port,
        state,
        code_challenge: codeChallenge
    }))}`, {
        ...opts
    }));
}
export function cliToken(cliTokenRequestDto: CliTokenRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: CliTokenResponseDto;
    }>("/api/auth/cli/token", oazapfts.json({
        ...opts,
        method: "POST",
        body: cliTokenRequestDto
    })));
}
export function oidcCallback(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/auth/oidc/callback", {
        ...opts
    }));
}
export function getBillingOverview(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BillingOverviewDto;
    }>("/api/billing/overview", {
        ...opts
    }));
}
export function getBillingPaymentFailureDetails(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BillingPaymentFailureDetailsDto;
    }>("/api/billing/payment-failures", {
        ...opts
    }));
}
export function listBillingEntitlements(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BillingEntitlementListDto;
    }>("/api/billing/entitlements", {
        ...opts
    }));
}
export function addBillingDomainEntitlement(billingDomainEntitlementCreateDto: BillingDomainEntitlementCreateDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: BillingEntitlementDto;
    }>("/api/billing/entitlements/domains", oazapfts.json({
        ...opts,
        method: "POST",
        body: billingDomainEntitlementCreateDto
    })));
}
export function revokeBillingEntitlement(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BillingEntitlementDto;
    }>(`/api/billing/entitlements/${encodeURIComponent(id)}/revoke`, {
        ...opts,
        method: "POST"
    }));
}
export function listStorageOffers(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: StorageOfferListDto;
    }>("/api/billing/storage-offers", {
        ...opts
    }));
}
export function createStorageOffer(storageOfferCreateDto: StorageOfferCreateDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: StorageOfferDto;
    }>("/api/billing/storage-offers", oazapfts.json({
        ...opts,
        method: "POST",
        body: storageOfferCreateDto
    })));
}
export function getStorageOfferClaims(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: StorageOfferClaimsDto;
    }>(`/api/billing/storage-offers/${encodeURIComponent(id)}/claims`, {
        ...opts
    }));
}
export function closeStorageOffer(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/billing/storage-offers/${encodeURIComponent(id)}/close`, {
        ...opts,
        method: "POST"
    }));
}
export function listUsers({ cursor, limit, q, sort, order }: {
    cursor?: string;
    limit?: string;
    q?: string;
    sort?: UserSortField;
    order?: SortOrder;
} = {}, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: UserListResponseDto;
    }>(`/api/user${QS.query(QS.explode({
        cursor,
        limit,
        q,
        sort,
        order
    }))}`, {
        ...opts
    }));
}
export function getUser(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: UserGetResponseDto;
    }>(`/api/user/${encodeURIComponent(id)}`, {
        ...opts
    }));
}
export function updateUser(id: string, userUpdateRequestDto: UserUpdateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: UserUpdateResponseDto;
    }>(`/api/user/${encodeURIComponent(id)}`, oazapfts.json({
        ...opts,
        method: "PATCH",
        body: userUpdateRequestDto
    })));
}
export function deleteUser(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/user/${encodeURIComponent(id)}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function linkUserDiscord(id: string, userDiscordLinkRequestDto: UserDiscordLinkRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: UserDiscordLinkDto;
    }>(`/api/user/${encodeURIComponent(id)}/discord`, oazapfts.json({
        ...opts,
        method: "PUT",
        body: userDiscordLinkRequestDto
    })));
}
export function unlinkUserDiscord(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/user/${encodeURIComponent(id)}/discord`, {
        ...opts,
        method: "DELETE"
    }));
}
export function listUserSessions(userId: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: SessionListResponseDto;
    }>(`/api/user/${encodeURIComponent(userId)}/session`, {
        ...opts
    }));
}
export function deleteUserSessions(userId: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/user/${encodeURIComponent(userId)}/session`, {
        ...opts,
        method: "DELETE"
    }));
}
export function getUserFeatures(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: UserFeaturesResponseDto;
    }>(`/api/user/${encodeURIComponent(id)}/features`, {
        ...opts
    }));
}
export function setUserFeature(id: string, flag: string, featureOverrideSetRequestDto: FeatureOverrideSetRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: FeatureOverrideDto;
    }>(`/api/user/${encodeURIComponent(id)}/features/${encodeURIComponent(flag)}`, oazapfts.json({
        ...opts,
        method: "PUT",
        body: featureOverrideSetRequestDto
    })));
}
export function clearUserFeature(id: string, flag: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/user/${encodeURIComponent(id)}/features/${encodeURIComponent(flag)}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function listUserConnections(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: ConnectionListResponseDto;
    }>(`/api/user/${encodeURIComponent(id)}/connections`, {
        ...opts
    }));
}
export function getUserBilling(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: UserBillingResponseDto;
    }>(`/api/user/${encodeURIComponent(id)}/billing`, {
        ...opts
    }));
}
export function createUserBillingProviderUrl(id: string, userBillingReasonDto: UserBillingReasonDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: UserBillingProviderUrlDto;
    }>(`/api/user/${encodeURIComponent(id)}/billing/provider-url`, oazapfts.json({
        ...opts,
        method: "POST",
        body: userBillingReasonDto
    })));
}
export function resyncUserBilling(id: string, userBillingReasonDto: UserBillingReasonDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/user/${encodeURIComponent(id)}/billing/resync`, oazapfts.json({
        ...opts,
        method: "POST",
        body: userBillingReasonDto
    })));
}
export function cancelUserBilling(id: string, userBillingCancelDto: UserBillingCancelDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/user/${encodeURIComponent(id)}/billing/cancel`, oazapfts.json({
        ...opts,
        method: "POST",
        body: userBillingCancelDto
    })));
}
export function reactivateUserBilling(id: string, userBillingReasonDto: UserBillingReasonDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/user/${encodeURIComponent(id)}/billing/reactivate`, oazapfts.json({
        ...opts,
        method: "POST",
        body: userBillingReasonDto
    })));
}
export function resendUserBillingStatement(id: string, invoiceId: string, userBillingReasonDto: UserBillingReasonDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/user/${encodeURIComponent(id)}/billing/statements/${encodeURIComponent(invoiceId)}/resend`, oazapfts.json({
        ...opts,
        method: "POST",
        body: userBillingReasonDto
    })));
}
export function getUserBillingEntitlements(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: UserBillingEntitlementsDto;
    }>(`/api/user/${encodeURIComponent(id)}/billing/entitlements`, {
        ...opts
    }));
}
export function addUserBillingEntitlement(id: string, userBillingEntitlementCreateDto: UserBillingEntitlementCreateDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: UserBillingEntitlementCreatedDto;
    }>(`/api/user/${encodeURIComponent(id)}/billing/entitlements`, oazapfts.json({
        ...opts,
        method: "POST",
        body: userBillingEntitlementCreateDto
    })));
}
export function getUserFamily(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: UserFamilyResponseDto;
    }>(`/api/user/${encodeURIComponent(id)}/family`, {
        ...opts
    }));
}
export function liftUserFamilyRejoinWait(id: string, userFamilyLiftWaitRequestDto: UserFamilyLiftWaitRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/user/${encodeURIComponent(id)}/family/rejoin-wait/lift`, oazapfts.json({
        ...opts,
        method: "POST",
        body: userFamilyLiftWaitRequestDto
    })));
}
export function listUserSupportLogSessions(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: SupportLogSessionListResponseDto;
    }>(`/api/user/${encodeURIComponent(id)}/support-log-sessions`, {
        ...opts
    }));
}
export function deleteSession(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/session/${encodeURIComponent(id)}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function listRepositories({ cursor, limit, userId, q, connectionType, siteCode, worm, status, sort, order }: {
    cursor?: string;
    limit?: string;
    userId?: string;
    q?: string;
    connectionType?: "immich" | "standalone" | "restic" | "macos" | "windows" | "linux";
    siteCode?: string;
    worm?: "true" | "false";
    status?: "incomplete" | "complete" | "warn" | "failed" | "cancelled" | "skipped" | "none";
    sort?: RepositorySortField;
    order?: SortOrder;
} = {}, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: RepositoryListResponseDto;
    }>(`/api/repository${QS.query(QS.explode({
        cursor,
        limit,
        userId,
        q,
        connectionType,
        siteCode,
        worm,
        status,
        sort,
        order
    }))}`, {
        ...opts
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
export function deleteRepository(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/repository/${encodeURIComponent(id)}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function repositoryUrl(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: RepositoryUrlResponseDto;
    }>(`/api/repository/${encodeURIComponent(id)}/url`, {
        ...opts,
        method: "POST"
    }));
}
export function listAllowlist({ cursor, limit }: {
    cursor?: string;
    limit?: string;
} = {}, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: AllowlistListResponseDto;
    }>(`/api/allowlist${QS.query(QS.explode({
        cursor,
        limit
    }))}`, {
        ...opts
    }));
}
export function addAllowlistEntry(allowlistAddRequestDto: AllowlistAddRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: AllowlistEntryResponseDto;
    }>("/api/allowlist", oazapfts.json({
        ...opts,
        method: "POST",
        body: allowlistAddRequestDto
    })));
}
export function removeAllowlistEntry(email: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/allowlist/${encodeURIComponent(email)}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function inviteEmails(allowlistInviteRequestDto: AllowlistInviteRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: AllowlistEntriesResponseDto;
    }>("/api/allowlist/invite", oazapfts.json({
        ...opts,
        method: "POST",
        body: allowlistInviteRequestDto
    })));
}
export function inviteBatch(allowlistInviteBatchRequestDto: AllowlistInviteBatchRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: AllowlistEntriesResponseDto;
    }>("/api/allowlist/invite-batch", oazapfts.json({
        ...opts,
        method: "POST",
        body: allowlistInviteBatchRequestDto
    })));
}
export function startInvestigation(columboInvestigateRequestDto: ColumboInvestigateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: ColumboInvestigationDto;
    }>("/api/columbo/investigations", oazapfts.json({
        ...opts,
        method: "POST",
        body: columboInvestigateRequestDto
    })));
}
export function getInvestigation(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: ColumboInvestigationDto;
    }>(`/api/columbo/investigations/${encodeURIComponent(id)}`, {
        ...opts
    }));
}
export function listBatches(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: DiscordInviteBatchListResponseDto;
    }>("/api/discord-invites/batches", {
        ...opts
    }));
}
export function cancelBatch(id: string, { revokeUnused }: {
    revokeUnused?: "true" | "false";
} = {}, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: DiscordInviteBatchCancelResponseDto;
    }>(`/api/discord-invites/batches/${encodeURIComponent(id)}${QS.query(QS.explode({
        revokeUnused
    }))}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function listClaims(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: DiscordInviteClaimListResponseDto;
    }>("/api/discord-invites", {
        ...opts
    }));
}
export function revokeClaim(discordUserId: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/discord-invites/${encodeURIComponent(discordUserId)}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function listInviteCodes(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: InviteCodeListResponseDto;
    }>("/api/invite-codes", {
        ...opts
    }));
}
export function createInviteCode(inviteCodeCreateRequestDto: InviteCodeCreateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: InviteCodeResponseDto;
    }>("/api/invite-codes", oazapfts.json({
        ...opts,
        method: "POST",
        body: inviteCodeCreateRequestDto
    })));
}
export function getInviteCode(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: InviteCodeGetResponseDto;
    }>(`/api/invite-codes/${encodeURIComponent(id)}`, {
        ...opts
    }));
}
export function revokeInviteCode(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: InviteCodeResponseDto;
    }>(`/api/invite-codes/${encodeURIComponent(id)}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function listSettings(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: SettingsListResponseDto;
    }>("/api/settings", {
        ...opts
    }));
}
export function setSettings(scope: string, settingsValueDto: SettingsValueDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: SettingsEntryResponseDto;
    }>(`/api/settings/${encodeURIComponent(scope)}`, oazapfts.json({
        ...opts,
        method: "PUT",
        body: settingsValueDto
    })));
}
export function deleteSettings(scope: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/settings/${encodeURIComponent(scope)}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function listFeatures(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: FeatureFlagListResponseDto;
    }>("/api/features", {
        ...opts
    }));
}
export function listFeatureUsers(flag: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: FeatureUsersResponseDto;
    }>(`/api/features/${encodeURIComponent(flag)}/users`, {
        ...opts
    }));
}
export function enableFeatureBatch(flag: string, featureEnableBatchRequestDto: FeatureEnableBatchRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: FeatureEnableBatchResponseDto;
    }>(`/api/features/${encodeURIComponent(flag)}/enable-batch`, oazapfts.json({
        ...opts,
        method: "POST",
        body: featureEnableBatchRequestDto
    })));
}
export function listTestingGroups(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: TestingGroupListResponseDto;
    }>("/api/testing-groups", {
        ...opts
    }));
}
export function createTestingGroup(testingGroupCreateRequestDto: TestingGroupCreateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: TestingGroupResponseDto;
    }>("/api/testing-groups", oazapfts.json({
        ...opts,
        method: "POST",
        body: testingGroupCreateRequestDto
    })));
}
export function getTestingGroup(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: TestingGroupGetResponseDto;
    }>(`/api/testing-groups/${encodeURIComponent(id)}`, {
        ...opts
    }));
}
export function updateTestingGroup(id: string, testingGroupUpdateRequestDto: TestingGroupUpdateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: TestingGroupResponseDto;
    }>(`/api/testing-groups/${encodeURIComponent(id)}`, oazapfts.json({
        ...opts,
        method: "PATCH",
        body: testingGroupUpdateRequestDto
    })));
}
export function deleteTestingGroup(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/testing-groups/${encodeURIComponent(id)}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function addTestingGroupMembers(id: string, testingGroupMembersAddRequestDto: TestingGroupMembersAddRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: TestingGroupMembersAddResponseDto;
    }>(`/api/testing-groups/${encodeURIComponent(id)}/members`, oazapfts.json({
        ...opts,
        method: "POST",
        body: testingGroupMembersAddRequestDto
    })));
}
export function removeTestingGroupMember(id: string, userId: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/testing-groups/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function createTestingGroupInviteLink(id: string, testingGroupInviteLinkCreateRequestDto: TestingGroupInviteLinkCreateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: TestingGroupInviteLinkResponseDto;
    }>(`/api/testing-groups/${encodeURIComponent(id)}/invite-links`, oazapfts.json({
        ...opts,
        method: "POST",
        body: testingGroupInviteLinkCreateRequestDto
    })));
}
export function revokeTestingGroupInviteLink(id: string, linkId: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: TestingGroupInviteLinkResponseDto;
    }>(`/api/testing-groups/${encodeURIComponent(id)}/invite-links/${encodeURIComponent(linkId)}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function listAnnouncements(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: AnnouncementListResponseDto;
    }>("/api/announcements", {
        ...opts
    }));
}
export function createAnnouncement(announcementCreateRequestDto: AnnouncementCreateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: AnnouncementResponseDto;
    }>("/api/announcements", oazapfts.json({
        ...opts,
        method: "POST",
        body: announcementCreateRequestDto
    })));
}
export function getAnnouncement(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: AnnouncementResponseDto;
    }>(`/api/announcements/${encodeURIComponent(id)}`, {
        ...opts
    }));
}
export function updateAnnouncement(id: string, announcementUpdateRequestDto: AnnouncementUpdateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: AnnouncementResponseDto;
    }>(`/api/announcements/${encodeURIComponent(id)}`, oazapfts.json({
        ...opts,
        method: "PATCH",
        body: announcementUpdateRequestDto
    })));
}
export function deleteAnnouncement(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/announcements/${encodeURIComponent(id)}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function previewEmail(emailPreviewRequestDto: EmailPreviewRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: EmailPreviewResponseDto;
    }>("/api/email/preview", oazapfts.json({
        ...opts,
        method: "POST",
        body: emailPreviewRequestDto
    })));
}
export function sendTestEmail(emailTestRequestDto: EmailTestRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/email/test", oazapfts.json({
        ...opts,
        method: "POST",
        body: emailTestRequestDto
    })));
}
export function resolveEmailAudience(emailAudienceRequestDto: EmailAudienceRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: EmailAudienceResponseDto;
    }>("/api/email/audience", oazapfts.json({
        ...opts,
        method: "POST",
        body: emailAudienceRequestDto
    })));
}
export function listEmailCampaigns({ cursor, limit, stage }: {
    cursor?: string;
    limit?: string;
    stage?: "draft" | "scheduled" | "dispatched";
} = {}, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: EmailCampaignListResponseDto;
    }>(`/api/email/campaigns${QS.query(QS.explode({
        cursor,
        limit,
        stage
    }))}`, {
        ...opts
    }));
}
export function createEmailCampaign(emailCampaignCreateRequestDto: EmailCampaignCreateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: EmailCampaignResponseDto;
    }>("/api/email/campaigns", oazapfts.json({
        ...opts,
        method: "POST",
        body: emailCampaignCreateRequestDto
    })));
}
export function createEmailDraft(emailDraftRequestDto: EmailDraftRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: EmailCampaignResponseDto;
    }>("/api/email/drafts", oazapfts.json({
        ...opts,
        method: "POST",
        body: emailDraftRequestDto
    })));
}
export function updateEmailDraft(id: string, emailDraftRequestDto: EmailDraftRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: EmailCampaignResponseDto;
    }>(`/api/email/campaigns/${encodeURIComponent(id)}`, oazapfts.json({
        ...opts,
        method: "PUT",
        body: emailDraftRequestDto
    })));
}
export function deleteEmailCampaign(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/email/campaigns/${encodeURIComponent(id)}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function getEmailCampaign(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: EmailCampaignResponseDto;
    }>(`/api/email/campaigns/${encodeURIComponent(id)}`, {
        ...opts
    }));
}
export function sendEmailDraft(id: string, emailCampaignSendRequestDto: EmailCampaignSendRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: EmailCampaignResponseDto;
    }>(`/api/email/campaigns/${encodeURIComponent(id)}/send`, oazapfts.json({
        ...opts,
        method: "POST",
        body: emailCampaignSendRequestDto
    })));
}
export function unscheduleEmailCampaign(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: EmailCampaignResponseDto;
    }>(`/api/email/campaigns/${encodeURIComponent(id)}/unschedule`, {
        ...opts,
        method: "POST"
    }));
}
export function listEmailCampaignRecipients(id: string, { cursor, limit, status }: {
    cursor?: string;
    limit?: string;
    status?: "pending" | "sent" | "failed" | "suppressed";
} = {}, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: EmailCampaignRecipientListResponseDto;
    }>(`/api/email/campaigns/${encodeURIComponent(id)}/recipients${QS.query(QS.explode({
        cursor,
        limit,
        status
    }))}`, {
        ...opts
    }));
}
export function retryEmailCampaign(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: EmailCampaignResponseDto;
    }>(`/api/email/campaigns/${encodeURIComponent(id)}/retry`, {
        ...opts,
        method: "POST"
    }));
}
export function listEmailSuppressions({ cursor, limit, q }: {
    cursor?: string;
    limit?: string;
    q?: string;
} = {}, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: EmailSuppressionListResponseDto;
    }>(`/api/email/suppressions${QS.query(QS.explode({
        cursor,
        limit,
        q
    }))}`, {
        ...opts
    }));
}
export function addEmailSuppression(emailSuppressionCreateRequestDto: EmailSuppressionCreateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: EmailSuppressionResponseDto;
    }>("/api/email/suppressions", oazapfts.json({
        ...opts,
        method: "POST",
        body: emailSuppressionCreateRequestDto
    })));
}
export function removeEmailSuppression(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/email/suppressions/${encodeURIComponent(id)}`, {
        ...opts,
        method: "DELETE"
    }));
}
export function getStats(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: StatsResponseDto;
    }>("/api/stats", {
        ...opts
    }));
}
