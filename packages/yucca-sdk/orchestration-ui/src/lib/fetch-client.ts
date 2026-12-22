/**
 * FUTO Backups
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
export const servers = {};
export type ApiKeyDto = {
    id: string;
    name: string;
    /** The first characters of the key, to tell keys apart */
    prefix: string;
    createdAt: string;
    lastUsedAt?: string;
};
export type ApiKeyListResponseDto = {
    keys: ApiKeyDto[];
};
export type ApiKeyCreateRequestDto = {
    name: string;
};
export type ApiKeyCreateResponseDto = {
    key: ApiKeyDto;
    /** Shown once; send it as "Authorization: Bearer <secret>" */
    secret: string;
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
export type DeviceFlowIdentityPollRequestDto = {
    /** Device verification code */
    deviceCode: string;
};
export type DeviceFlowPollStatus = "PENDING" | "SLOW_DOWN" | "SUCCESS" | "FAILURE";
export type DeviceFlowFailureReason = "NOT_CONNECTED" | "DEVICE_FLOW_FAILED" | "WRONG_ACCOUNT" | "UNKNOWN";
export type DeviceFlowPollDto = {
    status: DeviceFlowPollStatus;
    /** Device session token */
    accessToken?: string;
    /** Connected backend ID */
    backendId?: string;
    /** Authenticated user ID */
    userId?: string;
    /** Failure reason */
    reason?: DeviceFlowFailureReason;
};
export type CreateSessionRequestDto = {
    token: string;
};
export type TicketAction = "repository.delete" | "repository.disable-worm";
export type TicketCreateRequestDto = {
    action: TicketAction;
    /** Repository the ticket is bound to */
    repositoryId: string;
};
export type TicketCreateResponseDto = {
    /** Identity provider URL the browser must be sent to */
    redirectTo: string;
};
export type BackendType = "yucca" | "local" | "s3";
export type BackendDto = {
    id: string;
    "type": BackendType;
    description: string;
    isOnline: boolean;
    /** Whether FUTO Backups rejected the stored session, so the account must log in again */
    signedOut?: boolean;
    error?: string;
    /** Email of the FUTO Backups account this server is linked to */
    email?: string;
    /** FUTO Backups web app where the linked account is managed, for backups not held by this server */
    webUrl?: string;
};
export type BackendsResponseDto = {
    backends: BackendDto[];
};
export type BackendUsageResponseDto = {
    /** Billed bytes across every connection of the connected FUTO Backups account, 0 when none is connected */
    billableBytes: number;
};
export type BackendFeaturesResponseDto = {
    /** Feature flags of the connected FUTO Backups account, empty when none is connected */
    features: {
        [key: string]: boolean;
    };
};
export type CreateLocalBackendRequestDto = {
    path: string;
};
export type BackendResponseDto = {
    backend: BackendDto;
};
export type BackendReferenceDto = {
    id: string;
    name: string;
};
export type BackendReferencesResponseDto = {
    /** Repositories this server stores on the backend */
    repositories: BackendReferenceDto[];
    /** Backup schedules that include one of those repositories, except the one the Immich integration manages */
    schedules: BackendReferenceDto[];
    /** Whether the Immich integration backs up to this backend */
    immichIntegration: boolean;
    /** Whether this server can delete the repository data stored on the backend */
    canDeleteData: boolean;
};
export type BackendDeleteRequestDto = {
    /** Also delete the repository data on the backend; by default only this server forgets it */
    deleteData?: boolean;
    /** Remove the backend repositories from the backup schedules that include them */
    detachSchedules?: boolean;
    /** Turn off the Immich integration and remove its schedule when it backs up to this backend */
    detachImmichIntegration?: boolean;
};
export type BillingStatus = "new" | "active" | "inactive";
export type BillingRoute = "provider_merchant" | "self_managed";
export type BillingInactiveReason = "payment_failed" | "cancelled";
export type BillingStatementDto = {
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
};
export type BillingDto = {
    /** Whether FUTO Backups takes payments */
    enabled: boolean;
    /** Whether new backups need an active subscription */
    required: boolean;
    /** When usage starts being charged, in UTC */
    startsAt: string | null;
    /** Whether usage is being charged */
    started: boolean;
    /** How long backups continue after a failed payment */
    gracePeriodDays: number;
    /** How long data is kept after a subscription ends */
    retentionDays: number;
    status: (BillingStatus) | null;
    route: (BillingRoute) | null;
    currentPeriodStart: string | null;
    currentPeriodEnd: string | null;
    cancelAt: string | null;
    /** Why the subscription is inactive, when it is */
    inactiveReason: (BillingInactiveReason) | null;
    /** When the current payment failure started */
    paymentFailedAt: string | null;
    /** Currency of the price and the minimum charge */
    currency: string | null;
    /** Minimum required charge, in cents/minor unit. */
    minimumCharge: number | null;
    estimate: {
        megabyteMonths: number;
        /** Usage from earlier periods not charged yet */
        carriedOverMegabyteMonths: number;
        /** In the minor unit of the currency, including carried-over usage */
        amount: number;
        currency: string;
    } | null;
    statements: BillingStatementDto[];
    /** Current billable storage in bytes, including the family. */
    billableBytes?: number;
    /** Backups this account pays for, or must pay for to keep. 0 when someone else pays. */
    activeBackups: number;
    /** The family's owner, when someone else pays for this account */
    payer: {
        name: string;
        backupsAllowed: boolean;
    } | null;
    /** When the family this account left today stops paying for its backups */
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
    /** The FUTO Backups web app, where the full pricing is published */
    webUrl: string;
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
    /** What the card form needs, for countries paid there */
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
export type BillingPaymentStatus = "active" | "requires_action";
export type BillingPaymentDto = {
    status: BillingPaymentStatus;
    subscription: string;
    /** For the bank check the browser must show, when one is needed */
    clientSecret: string | null;
};
export type BillingPaymentFinishRequestDto = {
    /** The subscription whose bank check just finished */
    subscription: string;
};
export type BillingPaymentMethodDto = {
    /** Where to send the browser to change the card on Stripe's page */
    url: string | null;
    /** What the card form needs, for subscriptions paid there */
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
export type BillingPaymentMethodStatus = "replaced" | "requires_action";
export type BillingPaymentMethodResultDto = {
    status: BillingPaymentMethodStatus;
    setupIntent: string;
    /** For the bank check the browser must show, when one is needed */
    clientSecret: string | null;
};
export type BillingPaymentMethodFinishRequestDto = {
    /** The card setup whose bank check just finished */
    setupIntent: string;
};
export type BandwidthDto = {
    bytesPerSec: number;
    quietHours?: string;
};
export type ConnectionsSource = "override" | "well-known" | "cores";
export type ConnectionsPlacementDto = {
    siteCode: string | null;
    storageClusterCode: string | null;
    /** Connections used here when no override is set */
    automatic: number;
    /** Connections the next restic run here will use */
    effective: number;
    source: ConnectionsSource;
};
export type ConnectionsDto = {
    /** Stored override, null when automatic */
    "override": number | null;
    /** Resolution for each distinct placement of the local repositories, or the global one without any */
    placements: ConnectionsPlacementDto[];
    min: number;
    max: number;
};
export type ConfigResponseDto = {
    bandwidth: BandwidthDto;
    connections: ConnectionsDto;
};
export type ConfigUpdateRequestDto = {
    bandwidth?: BandwidthDto;
    /** Restic REST connections override, null to resolve it automatically */
    connections?: number | null;
};
export type FilesystemListingItemDto = {
    path: string;
    isDirectory: boolean;
};
export type FilesystemListingResponseDto = {
    parent: string;
    path: string;
    items: FilesystemListingItemDto[];
};
export type ImmichLibraryDto = {
    id: string;
    name: string;
    importPaths: string[];
    exclusionPatterns: string[];
};
export type ImmichStateDto = {
    dataPath: string;
    dataFolders: string[];
    libraries: ImmichLibraryDto[];
};
export type ImmichIntegrationConfigurationDto = {
    dataFolders: string[];
    backupConfiguration: boolean;
    /** IDs of the external libraries to back up. Use ["all"] to back up every library, including ones added later. */
    libraries: string[];
};
export type ImmichIntegrationDto = {
    id: string;
    scheduleId: string;
    configuration: ImmichIntegrationConfigurationDto;
};
export type IntegrationsResponseDto = {
    immichState?: ImmichStateDto;
    immichIntegration?: ImmichIntegrationDto;
};
export type BackupStatus = "incomplete" | "complete" | "warn" | "failed" | "cancelled";
export type RepositoryMetricsDto = {
    lastStarted?: string | null;
    lastBackup?: string | null;
    lastBackupStatus?: (BackupStatus) | null;
    lastBackupDuration?: number | null;
    sizeBytes: number;
};
export type RepositoryMeterDto = {
    sizeBytes: number;
    objectCount: number;
    lastUpdated?: string | null;
};
export type RepositoryBackendDto = {
    id: string;
    "type": BackendType;
    online: boolean;
};
export type RepositoryBackendsDto = {
    primary: RepositoryBackendDto;
    secondary: RepositoryBackendDto[];
};
export type RetentionPolicyDto = {
    keepLast?: number;
    keepWithin?: string;
    keepWithinHourly?: string;
    keepWithinDaily?: string;
    keepWithinWeekly?: string;
    keepWithinMonthly?: string;
    keepWithinYearly?: string;
};
export type RepositoryConfigurationDto = {
    paths: string[];
    /** Files and folders left out of the backup */
    excludePaths?: string[];
    /** Glob patterns matched against absolute paths; a bare name matches at any depth */
    excludePatterns?: string[];
    retentionPolicy?: (RetentionPolicyDto) | null;
    /** Whether this server only restores from the repository and never backs up to it */
    restoreOnly: boolean;
};
export type BackupStateKind = "running" | "queued" | "incomplete" | "complete" | "warn" | "failed" | "cancelled" | "never";
export type JobProgressDto = {
    percentDone: number;
    scanning: boolean;
    estimatedEndAt?: string;
    bytesDone?: number;
    totalBytes?: number;
    bytesPerSecond?: number;
    currentFiles: string[];
};
export type BackupRunDto = {
    jobId?: string;
    status: BackupStatus;
    at: string;
    duration?: number;
};
export type RepositoryBackupStateDto = {
    state: BackupStateKind;
    /** The queued or running backup job */
    jobId?: string;
    /** When the queued or running backup job was queued or started */
    since?: string;
    progress?: JobProgressDto;
    /** The most recent finished backup, also while another one runs */
    last?: BackupRunDto;
};
export type LocalRepositoryDto = {
    id: string;
    worm: boolean;
    name: string;
    siteCode: string | null;
    storageClusterCode: string | null;
    /** Type of the connection that owns the repository on FUTO Backups */
    connectionType?: string;
    metrics: RepositoryMetricsDto;
    meter?: RepositoryMeterDto;
    backends?: RepositoryBackendsDto;
    configuration?: RepositoryConfigurationDto;
    backupState?: RepositoryBackupStateDto;
};
export type ScheduleDto = {
    id: string;
    name: string;
    paused: boolean;
    cron: string;
    repositories: string[];
    lastRun?: string;
    lastFinished?: string;
};
export type YuccaJobName = "repository-backup" | "repository-prune" | "repository-restore" | "repository-restore-from-point" | "repository-snapshot-forget" | "repository-sync-metrics";
export type YuccaJobStatus = "queued" | "running" | "complete" | "warn" | "failed" | "cancelled" | "incomplete";
export type JobUnreadablePathDto = {
    path: string;
    message: string;
};
export type JobSummaryDto = {
    "type": "backup";
    filesNew: number;
    filesChanged: number;
    totalFilesProcessed: number;
    totalBytesProcessed: number;
    dataAdded?: number;
    snapshotId?: string;
} | {
    "type": "restore";
    filesRestored: number;
    filesSkipped: number;
    bytesRestored: number;
} | {
    "type": "prune";
    kept: number;
    removed: number;
};
export type JobSupportDto = {
    /** Support code to share with FUTO when the logs were streamed */
    sessionId?: string;
    /** Log lines that could not be streamed in time */
    droppedLines: number;
    /** Log lines that could not be written to the local support log */
    localDroppedLines: number;
};
export type JobOutcomeDto = {
    errors: string[];
    /** Files and folders a backup could not read, each listed once */
    unreadable?: JobUnreadablePathDto[];
    summary?: JobSummaryDto;
    support?: JobSupportDto;
};
export type JobDto = {
    id: string;
    name: YuccaJobName;
    repositoryId: string;
    status: YuccaJobStatus;
    queuedAt: string;
    start?: string;
    end?: string;
    progress?: JobProgressDto;
    outcome?: JobOutcomeDto;
    /** Queued automatically to resume a backup that was interrupted by a restart or crash */
    resumed?: boolean;
};
export type ImmichDatabaseDumpConfigDto = {
    enabled: boolean;
    keepLastAmount: number;
};
export type ImmichBackupStatusDto = {
    integration?: ImmichIntegrationDto;
    repository?: LocalRepositoryDto;
    backend?: BackendDto;
    schedule?: ScheduleDto;
    latestBackupJob?: JobDto;
    databaseDump?: ImmichDatabaseDumpConfigDto;
    databaseDumpWarningIgnored?: boolean;
    databaseDumpWarningEnabled?: boolean;
    resticAvailable: boolean;
};
export type ConfigureImmichIntegrationRequestDto = {
    name: string;
    worm: boolean;
    cron: string;
    dataFolders: string[];
    backupConfiguration: boolean;
    /** IDs of the external libraries to back up. Use ["all"] to back up every library, including ones added later. */
    libraries: string[];
    retentionPolicy?: (RetentionPolicyDto) | null;
    paused?: boolean;
    repositoryId?: string;
};
export type ConfigureImmichIntegrationResponseDto = {
    repositoryId: string;
};
export type ConfigureImmichDatabaseDumpRequestDto = {
    enabled?: boolean;
    keepLastAmount?: number;
};
export type ImmichRollbackRequestDto = {
    repositoryId: string;
    snapshotId: string;
    backupFileName?: string;
};
export type JobListResponseDto = {
    jobs: JobDto[];
};
export type BootstrapStatus = "not-ready" | "ready" | "error";
export type TelemetryLevel = "full" | "none";
export type OnboardingStatusResponseDto = {
    status: BootstrapStatus;
    error?: string;
    hasTelemetry: TelemetryLevel;
    requiresAuthentication: boolean;
    isAuthenticated: boolean;
    hasOnboardedKey: boolean;
    hasBackend: boolean;
    hasBackup: boolean;
    hasSchedule: boolean;
    hasSkippedExtraConfig: boolean;
    restoreJobId?: string;
};
export type CurrentRecoveryKeyResponse = {
    recoveryKey: string;
};
export type ImportRecoveryKeyRequest = {
    recoveryKey: string;
};
export type ContinueAfterRestoreResponse = {
    databaseRestored: boolean;
};
export type RepositoryCreateRequestDto = {
    name: string;
    worm: boolean;
    /** Internal site code from environment metadata */
    site?: string;
    paths?: string[];
    /** Files and folders left out of the backup */
    excludePaths?: string[];
    /** Glob patterns matched against absolute paths; a bare name matches at any depth */
    excludePatterns?: string[];
    retentionPolicy?: (RetentionPolicyDto) | null;
};
export type RepositoryCreateResponseDto = {
    repository: LocalRepositoryDto;
};
export type RepositoryListResponseDto = {
    repositories: LocalRepositoryDto[];
};
export type SnapshotSummaryDto = {
    filesNew: number;
    filesChanged: number;
    filesUnmodified: number;
    totalFiles: number;
    totalBytes: number;
    dataAdded: number;
};
export type SnapshotDto = {
    id: string;
    time: string;
    paths: string[];
    tags?: string[];
    summary?: SnapshotSummaryDto;
};
export type InspectedLocalRepositoryDto = {
    id: string;
    worm: boolean;
    name: string;
    siteCode: string | null;
    storageClusterCode: string | null;
    /** Type of the connection that owns the repository on FUTO Backups */
    connectionType?: string;
    metrics: RepositoryMetricsDto;
    meter?: RepositoryMeterDto;
    backends?: RepositoryBackendsDto;
    configuration?: RepositoryConfigurationDto;
    backupState?: RepositoryBackupStateDto;
    snapshots?: SnapshotDto[];
};
export type RepositoryInspectResponseDto = {
    repositories: InspectedLocalRepositoryDto[];
};
export type RepositoryUpdateRequestDto = {
    name?: string;
    worm?: boolean;
    paths?: string[];
    /** Files and folders left out of the backup */
    excludePaths?: string[];
    /** Glob patterns matched against absolute paths; a bare name matches at any depth */
    excludePatterns?: string[];
    retentionPolicy?: (RetentionPolicyDto) | null;
    restoreOnly?: boolean;
};
export type RepositoryUpdateResponseDto = {
    repository: LocalRepositoryDto;
};
export type JobResponseDto = {
    jobId: string;
};
export type RepositorySyncDeletionResponseDto = {
    /** Whether the repository was deleted remotely and removed from this server */
    deleted: boolean;
};
export type RepositoryUnreadableReason = "wrong-key" | "not-a-repository" | "unknown";
export type RepositoryCheckImportResponseDto = {
    readable: boolean;
    reason?: RepositoryUnreadableReason;
};
export type RepositoryImportRequestDto = {
    /** Key of a repository created elsewhere: the recovery key of the FUTO Backups instance that created it, or its restic password. Omit for repositories created with the recovery key of this instance. */
    key?: string;
    /** Only restore from the repository, never back up to it */
    restoreOnly?: boolean;
};
export type RepositoryPrimaryBackendReconfigureRequestDto = {
    backendId: string;
};
export type ListSnapshotsResponseDto = {
    snapshots: SnapshotDto[];
};
export type RepositorySnapshotRestoreRequestDto = {
    target?: string;
    include?: string[];
};
export type RepositorySnapshotRestoreFromPointRequestDto = {
    yuccaConfig?: string;
    include?: string[];
};
export type ResticEndpointDto = {
    id: string;
    name: string;
    appendOnly: boolean;
    repositoryId: string;
    createdAt: string;
    sizeBytes?: number;
};
export type ResticEndpointListResponseDto = {
    enabled: boolean;
    port?: number;
    publicUrl?: string;
    endpoints: ResticEndpointDto[];
};
export type ResticEndpointCreateRequestDto = {
    name: string;
    /** Ignored with repositoryId: the endpoint inherits the append-only setting of that repository */
    appendOnly?: boolean;
    /** An existing repository to serve instead of creating one, from futoBackupsGetResticEndpointRepositories */
    repositoryId?: string;
};
export type ResticEndpointSecretResponseDto = {
    endpoint: ResticEndpointDto;
    /** Shown once; only its hash is kept */
    secret: string;
};
export type ResticEndpointRepositoryDto = {
    id: string;
    name: string;
    appendOnly: boolean;
    sizeBytes: number;
    connectionName?: string;
    connectionType: string;
    /** The repository belongs to the connection of this instance */
    thisInstance: boolean;
};
export type ResticEndpointRepositoryListResponseDto = {
    repositories: ResticEndpointRepositoryDto[];
};
export type ScheduleCreateRequestDto = {
    name: string;
    paused?: boolean;
    cron: string;
    repositories: string[];
};
export type ScheduleCreateResponseDto = {
    schedule: ScheduleDto;
};
export type ScheduleDefaultsDto = {
    daily: string;
    weekly: string;
    monthly: string;
};
export type ScheduleListResponseDto = {
    schedules: ScheduleDto[];
    defaults: ScheduleDefaultsDto;
    tz?: string;
};
export type ScheduleUpdateRequestDto = {
    name?: string;
    paused?: boolean;
    cron?: string;
    repositories?: string[];
};
export type ScheduleUpdateResponseDto = {
    schedule: ScheduleDto;
};
export type SpeedTestBlocker = "backup" | "restore";
export type SpeedTestState = "starting" | "waiting" | "running" | "finished" | "cancelled" | "failed";
export type SpeedTestDirection = "upload" | "download";
export type SpeedTestLiveDto = {
    connections: number;
    bitsPerSecond: number;
    elapsedMs: number;
    totalMs: number;
};
export type SpeedTestStageDto = {
    connections: number;
    /** Most requests seen in parallel while the stage ran */
    openedConnections: number;
    bitsPerSecond: number;
    /** Whether the speed reached the limit, so the real one may be higher */
    capped: boolean;
};
export type SpeedTestStagesDto = {
    /** The speed limit this direction ran under */
    maxBitsPerSecond: number;
    stages: SpeedTestStageDto[];
};
export type SpeedTestTrigger = "manual" | "automatic";
export type SpeedTestStageResultDto = {
    connections: number;
    /** Most requests seen in parallel while the stage ran */
    openedConnections: number;
    bitsPerSecond: number;
    /** Whether the speed reached the limit, so the real one may be higher */
    capped: boolean;
    /** Bits per second, one for each measured second */
    samples: number[];
};
export type SpeedTestMeasurementDto = {
    /** The lowest round trip time before the transfer started */
    rttMs: number | null;
    /** The average change from one round trip time to the next */
    jitterMs: number | null;
    /** The median round trip time while the transfer ran */
    loadedRttMs: number | null;
    /** The speed limit this direction ran under */
    maxBitsPerSecond: number;
    stages: SpeedTestStageResultDto[];
};
export type SpeedTestResultDto = {
    id: string;
    createdAt: string;
    trigger: SpeedTestTrigger;
    siteCode: string;
    connectionId: string | null;
    /** The connection setting in use when the test ran */
    connections: number;
    hostApp: string | null;
    hostVersion: string | null;
    sdkVersion: string | null;
    os: string | null;
    upload: SpeedTestMeasurementDto;
    /** Null when the test stopped before the download finished */
    download: (SpeedTestMeasurementDto) | null;
};
export type SpeedTestReason = "already_queued" | "cooldown" | "queue_full" | "not_needed" | "unavailable" | "not_allowed" | "expired" | "network" | "update_needed" | "crashed" | "backup_started" | "restore_started" | "shut_down" | "unknown";
export type SpeedTestDto = {
    id: string;
    state: SpeedTestState;
    direction: (SpeedTestDirection) | null;
    /** Place in the queue while waiting; 1 is next */
    position: number | null;
    estimatedWaitSeconds: number | null;
    /** Current speed while running */
    live: (SpeedTestLiveDto) | null;
    /** Set once the upload has been measured */
    upload: (SpeedTestStagesDto) | null;
    /** Set once the download has been measured */
    download: (SpeedTestStagesDto) | null;
    result: (SpeedTestResultDto) | null;
    /** Why the test failed or was stopped, null when a user stopped it */
    reason: (SpeedTestReason) | null;
    message: string | null;
    retryAfterSeconds: number | null;
};
export type SpeedTestStatusResponseDto = {
    /** Whether a FUTO Backups account with the speed-test feature is connected and restic-proxy is installed */
    available: boolean;
    /** The kind of job that is queued or running, which a test must not run beside */
    blockedBy: (SpeedTestBlocker) | null;
    /** Connections backups to FUTO Backups use now */
    connections: number;
    /** The current test, or the last one if it ended recently */
    test: (SpeedTestDto) | null;
};
export type SpeedTestListResponseDto = {
    results: SpeedTestResultDto[];
};
export type SpeedTestImageTheme = "dark" | "light";
export type SupportModeResponseDto = {
    /** How many more backup, cleanup, restore and delete runs use verbose restic logging */
    remainingRuns: number;
    /** Stream those runs’ logs to FUTO; requires the support-log-streaming feature */
    streamToFuto: boolean;
    /** Send file paths as-is instead of redacted placeholders */
    includePaths: boolean;
    /** Whether this account may stream support logs to FUTO */
    streamingAvailable: boolean;
};
export type SupportModeUpdateRequestDto = {
    /** How many more backup, cleanup, restore and delete runs use verbose restic logging */
    remainingRuns: number;
    /** Stream those runs’ logs to FUTO; requires the support-log-streaming feature */
    streamToFuto: boolean;
    /** Send file paths as-is instead of redacted placeholders */
    includePaths: boolean;
};
export type AnnouncementHost = "immich" | "standalone";
export type AnnouncementSeverity = "info" | "success" | "warning" | "danger";
export type AnnouncementDto = {
    id: string;
    title: string;
    /** Plain text; may contain line breaks */
    body: string;
    severity: AnnouncementSeverity;
    /** Dismissals are remembered locally, keyed by id */
    dismissable: boolean;
    link: {
        label: string;
        url: string;
    } | null;
    expiresAt: string;
};
export type AnnouncementListResponseDto = {
    /** Most severe first; empty when FUTO Backups is unreachable */
    items: AnnouncementDto[];
};
/**
 * List API keys
 */
export function futoBackupsGetApiKeys(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: ApiKeyListResponseDto;
    }>("/api/futo-backups/api-key", {
        ...opts
    }));
}
/**
 * Create an API key
 */
export function futoBackupsCreateApiKey(apiKeyCreateRequestDto: ApiKeyCreateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: ApiKeyCreateResponseDto;
    }>("/api/futo-backups/api-key", oazapfts.json({
        ...opts,
        method: "POST",
        body: apiKeyCreateRequestDto
    })));
}
/**
 * Revoke an API key
 */
export function futoBackupsRemoveApiKey(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/futo-backups/api-key/${encodeURIComponent(id)}`, {
        ...opts,
        method: "DELETE"
    }));
}
/**
 * Start connecting a FUTO Backups account
 */
export function futoBackupsConnectDeviceAuthorize(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: DeviceFlowStartDto;
    }>("/api/futo-backups/auth/oidc/device/authorize", {
        ...opts,
        method: "POST"
    }));
}
/**
 * Poll a FUTO Backups account connection
 */
export function futoBackupsConnectDeviceToken(deviceFlowIdentityPollRequestDto: DeviceFlowIdentityPollRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: DeviceFlowPollDto;
    }>("/api/futo-backups/auth/oidc/device/token", oazapfts.json({
        ...opts,
        method: "POST",
        body: deviceFlowIdentityPollRequestDto
    })));
}
/**
 * Start signing in with FUTO Backups account
 */
export function futoBackupsSessionDeviceAuthorize(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: DeviceFlowStartDto;
    }>("/api/futo-backups/auth/session/device/authorize", {
        ...opts,
        method: "POST"
    }));
}
/**
 * Poll a FUTO Backups account sign in
 */
export function futoBackupsSessionDeviceToken(deviceFlowIdentityPollRequestDto: DeviceFlowIdentityPollRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: DeviceFlowPollDto;
    }>("/api/futo-backups/auth/session/device/token", oazapfts.json({
        ...opts,
        method: "POST",
        body: deviceFlowIdentityPollRequestDto
    })));
}
/**
 * Create session
 */
export function futoBackupsCreateSession(createSessionRequestDto: CreateSessionRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/futo-backups/auth/session", oazapfts.json({
        ...opts,
        method: "POST",
        body: createSessionRequestDto
    })));
}
/**
 * Create a ticket
 */
export function futoBackupsCreateTicket(ticketCreateRequestDto: TicketCreateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: TicketCreateResponseDto;
    }>("/api/futo-backups/auth/ticket", oazapfts.json({
        ...opts,
        method: "POST",
        body: ticketCreateRequestDto
    })));
}
/**
 * List backends
 */
export function futoBackupsGetBackends(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BackendsResponseDto;
    }>("/api/futo-backups/backend", {
        ...opts
    }));
}
/**
 * Get billable usage
 */
export function futoBackupsGetUsage(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BackendUsageResponseDto;
    }>("/api/futo-backups/backend/usage", {
        ...opts
    }));
}
/**
 * Get feature flags
 */
export function futoBackupsGetFeatures(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BackendFeaturesResponseDto;
    }>("/api/futo-backups/backend/features", {
        ...opts
    }));
}
/**
 * Create a local backend
 */
export function futoBackupsCreateLocalBackend(createLocalBackendRequestDto: CreateLocalBackendRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: BackendResponseDto;
    }>("/api/futo-backups/backend/local", oazapfts.json({
        ...opts,
        method: "POST",
        body: createLocalBackendRequestDto
    })));
}
/**
 * List what uses a backend
 */
export function futoBackupsGetBackendReferences(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BackendReferencesResponseDto;
    }>(`/api/futo-backups/backend/${encodeURIComponent(id)}/references`, {
        ...opts
    }));
}
/**
 * Remove a backend
 */
export function futoBackupsDeleteBackend(id: string, backendDeleteRequestDto: BackendDeleteRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/futo-backups/backend/${encodeURIComponent(id)}`, oazapfts.json({
        ...opts,
        method: "DELETE",
        body: backendDeleteRequestDto
    })));
}
/**
 * Get billing
 */
export function futoBackupsGetBilling(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BillingDto;
    }>("/api/futo-backups/backend/billing", {
        ...opts
    }));
}
/**
 * Get pricing
 */
export function futoBackupsGetBillingPricing(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BillingPricingDto;
    }>("/api/futo-backups/backend/billing/pricing", {
        ...opts
    }));
}
/**
 * List billing countries
 */
export function futoBackupsGetBillingCountries(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BillingCountriesDto;
    }>("/api/futo-backups/backend/billing/countries", {
        ...opts
    }));
}
/**
 * Start a checkout
 */
export function futoBackupsStartCheckout(billingCheckoutRequestDto: BillingCheckoutRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: BillingCheckoutDto;
    }>("/api/futo-backups/backend/billing/checkout", oazapfts.json({
        ...opts,
        method: "POST",
        body: billingCheckoutRequestDto
    })));
}
/**
 * Subscribe
 */
export function futoBackupsCreateSubscription(billingPaymentRequestDto: BillingPaymentRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BillingPaymentDto;
    }>("/api/futo-backups/backend/billing/subscription", oazapfts.json({
        ...opts,
        method: "POST",
        body: billingPaymentRequestDto
    })));
}
/**
 * Confirm a subscription
 */
export function futoBackupsConfirmSubscription(billingPaymentFinishRequestDto: BillingPaymentFinishRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BillingPaymentDto;
    }>("/api/futo-backups/backend/billing/subscription/confirm", oazapfts.json({
        ...opts,
        method: "POST",
        body: billingPaymentFinishRequestDto
    })));
}
/**
 * Start changing the card
 */
export function futoBackupsStartPaymentMethod(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: BillingPaymentMethodDto;
    }>("/api/futo-backups/backend/billing/payment-method/start", {
        ...opts,
        method: "POST"
    }));
}
/**
 * Replace the card
 */
export function futoBackupsReplacePaymentMethod(billingPaymentMethodReplaceRequestDto: BillingPaymentMethodReplaceRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BillingPaymentMethodResultDto;
    }>("/api/futo-backups/backend/billing/payment-method/replace", oazapfts.json({
        ...opts,
        method: "POST",
        body: billingPaymentMethodReplaceRequestDto
    })));
}
/**
 * Finish changing the card
 */
export function futoBackupsFinishPaymentMethod(billingPaymentMethodFinishRequestDto: BillingPaymentMethodFinishRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BillingPaymentMethodResultDto;
    }>("/api/futo-backups/backend/billing/payment-method/finish", oazapfts.json({
        ...opts,
        method: "POST",
        body: billingPaymentMethodFinishRequestDto
    })));
}
/**
 * Get backups orchestrator configuration
 */
export function futoBackupsGetConfig(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: ConfigResponseDto;
    }>("/api/futo-backups/config", {
        ...opts
    }));
}
/**
 * Update backups orchestrator configuration
 */
export function futoBackupsUpdateConfig(configUpdateRequestDto: ConfigUpdateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: ConfigResponseDto;
    }>("/api/futo-backups/config", oazapfts.json({
        ...opts,
        method: "PUT",
        body: configUpdateRequestDto
    })));
}
/**
 * Reset the backups orchestrator
 */
export function futoBackupsResetOrchestrator(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/futo-backups/debug/reset", {
        ...opts,
        method: "POST"
    }));
}
/**
 * List files
 */
export function futoBackupsGetFileListing({ path }: {
    path?: string;
} = {}, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: FilesystemListingResponseDto;
    }>(`/api/futo-backups/fs${QS.query(QS.explode({
        path
    }))}`, {
        ...opts
    }));
}
/**
 * Get backup integrations
 */
export function futoBackupsGetIntegrations(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: IntegrationsResponseDto;
    }>("/api/futo-backups/integrations", {
        ...opts
    }));
}
/**
 * Get Immich backup status
 */
export function futoBackupsGetImmichBackupStatus(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: ImmichBackupStatusDto;
    }>("/api/futo-backups/integrations/immich/status", {
        ...opts
    }));
}
/**
 * Configure the Immich backup integration
 */
export function futoBackupsConfigureImmichIntegration(configureImmichIntegrationRequestDto: ConfigureImmichIntegrationRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: ConfigureImmichIntegrationResponseDto;
    }>("/api/futo-backups/integrations/immich", oazapfts.json({
        ...opts,
        method: "POST",
        body: configureImmichIntegrationRequestDto
    })));
}
/**
 * Ignore the Immich database dump warning
 */
export function futoBackupsIgnoreImmichDatabaseDumpWarning(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/futo-backups/integrations/immich/database-dump/ignore-warning", {
        ...opts,
        method: "POST"
    }));
}
/**
 * Configure Immich database dumps
 */
export function futoBackupsConfigureImmichDatabaseDump(configureImmichDatabaseDumpRequestDto: ConfigureImmichDatabaseDumpRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/futo-backups/integrations/immich/database-dump", oazapfts.json({
        ...opts,
        method: "POST",
        body: configureImmichDatabaseDumpRequestDto
    })));
}
/**
 * Roll Immich back to a snapshot
 */
export function futoBackupsStartImmichRollback(immichRollbackRequestDto: ImmichRollbackRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/futo-backups/integrations/immich/rollback", oazapfts.json({
        ...opts,
        method: "POST",
        body: immichRollbackRequestDto
    })));
}
/**
 * List jobs
 */
export function futoBackupsGetJobs(repositoryId: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: JobListResponseDto;
    }>(`/api/futo-backups/jobs${QS.query(QS.explode({
        repositoryId
    }))}`, {
        ...opts
    }));
}
/**
 * Get a job
 */
export function futoBackupsGetJob(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: JobDto;
    }>(`/api/futo-backups/jobs/${encodeURIComponent(id)}`, {
        ...opts
    }));
}
/**
 * Cancel a job
 */
export function futoBackupsCancelJob(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/futo-backups/jobs/${encodeURIComponent(id)}`, {
        ...opts,
        method: "DELETE"
    }));
}
/**
 * Download a job log
 */
export function futoBackupsDownloadJobLog(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchBlob<{
        status: 200;
        data: Blob;
    }>(`/api/futo-backups/jobs/${encodeURIComponent(id)}/download`, {
        ...opts
    }));
}
/**
 * Download a job support log
 */
export function futoBackupsDownloadJobSupportLog(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchBlob<{
        status: 200;
        data: Blob;
    }>(`/api/futo-backups/jobs/${encodeURIComponent(id)}/support-log/download`, {
        ...opts
    }));
}
/**
 * Get backup onboarding status
 */
export function futoBackupsOnboardingStatus(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: OnboardingStatusResponseDto;
    }>("/api/futo-backups/onboarding", {
        ...opts
    }));
}
/**
 * Get the backup recovery key
 */
export function futoBackupsCurrentRecoveryKey(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: CurrentRecoveryKeyResponse;
    }>("/api/futo-backups/onboarding/recovery-key", {
        ...opts
    }));
}
/**
 * Import a backup recovery key
 */
export function futoBackupsImportRecoveryKey(importRecoveryKeyRequest: ImportRecoveryKeyRequest, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/futo-backups/onboarding/recovery-key", oazapfts.json({
        ...opts,
        method: "PUT",
        body: importRecoveryKeyRequest
    })));
}
/**
 * Confirm the backup recovery key
 */
export function futoBackupsConfirmRecoveryKey(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/futo-backups/onboarding/recovery-key", {
        ...opts,
        method: "POST"
    }));
}
/**
 * Skip optional backup onboarding
 */
export function futoBackupsSkipOnboardingExtraConfig(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/futo-backups/onboarding/skip", {
        ...opts,
        method: "POST"
    }));
}
/**
 * Enable FUTO Backups telemetry
 */
export function futoBackupsEnableTelemetry(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/futo-backups/onboarding/telemetry", {
        ...opts,
        method: "POST"
    }));
}
/**
 * Continue after a restore
 */
export function futoBackupsContinueAfterRestore(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: ContinueAfterRestoreResponse;
    }>("/api/futo-backups/onboarding/restore/continue", {
        ...opts,
        method: "POST"
    }));
}
/**
 * Report a startup error
 */
export function futoBackupsReportError(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/futo-backups/onboarding/report-error", {
        ...opts,
        method: "POST"
    }));
}
/**
 * Create a new backup
 */
export function futoBackupsCreateRepository(repositoryCreateRequestDto: RepositoryCreateRequestDto, { backend }: {
    backend?: string;
} = {}, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: RepositoryCreateResponseDto;
    }>(`/api/futo-backups/repository${QS.query(QS.explode({
        backend
    }))}`, oazapfts.json({
        ...opts,
        method: "POST",
        body: repositoryCreateRequestDto
    })));
}
/**
 * List backups
 */
export function futoBackupsGetRepositories(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: RepositoryListResponseDto;
    }>("/api/futo-backups/repository", {
        ...opts
    }));
}
/**
 * List remote backups
 */
export function futoBackupsInspectRepositories({ backend }: {
    backend?: string;
} = {}, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: RepositoryInspectResponseDto;
    }>(`/api/futo-backups/repository/inspect${QS.query(QS.explode({
        backend
    }))}`, {
        ...opts
    }));
}
/**
 * Update a backup
 */
export function futoBackupsUpdateRepository(id: string, repositoryUpdateRequestDto: RepositoryUpdateRequestDto, { backend }: {
    backend?: string;
} = {}, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: RepositoryUpdateResponseDto;
    }>(`/api/futo-backups/repository/${encodeURIComponent(id)}${QS.query(QS.explode({
        backend
    }))}`, oazapfts.json({
        ...opts,
        method: "PATCH",
        body: repositoryUpdateRequestDto
    })));
}
/**
 * Remove a backup
 */
export function futoBackupsDeleteRepository(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/futo-backups/repository/${encodeURIComponent(id)}`, {
        ...opts,
        method: "DELETE"
    }));
}
/**
 * Start a backup
 */
export function futoBackupsCreateBackup(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: JobResponseDto;
    }>(`/api/futo-backups/repository/${encodeURIComponent(id)}`, {
        ...opts,
        method: "POST"
    }));
}
/**
 * Sync a remote deletion
 */
export function futoBackupsSyncRepositoryDeletion(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: RepositorySyncDeletionResponseDto;
    }>(`/api/futo-backups/repository/${encodeURIComponent(id)}/sync-deletion`, {
        ...opts,
        method: "POST"
    }));
}
/**
 * Check a repository import
 */
export function futoBackupsCheckImportRepository(id: string, backend: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: RepositoryCheckImportResponseDto;
    }>(`/api/futo-backups/repository/${encodeURIComponent(id)}/import${QS.query(QS.explode({
        backend
    }))}`, {
        ...opts
    }));
}
/**
 * Import a repository
 */
export function futoBackupsImportRepository(id: string, backend: string, repositoryImportRequestDto: RepositoryImportRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: RepositoryCreateResponseDto;
    }>(`/api/futo-backups/repository/${encodeURIComponent(id)}/import${QS.query(QS.explode({
        backend
    }))}`, oazapfts.json({
        ...opts,
        method: "POST",
        body: repositoryImportRequestDto
    })));
}
/**
 * Change the primary backend
 */
export function futoBackupsReconfigureRepositoryPrimaryBackend(id: string, repositoryPrimaryBackendReconfigureRequestDto: RepositoryPrimaryBackendReconfigureRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: RepositoryCreateResponseDto;
    }>(`/api/futo-backups/repository/${encodeURIComponent(id)}/backend`, oazapfts.json({
        ...opts,
        method: "PUT",
        body: repositoryPrimaryBackendReconfigureRequestDto
    })));
}
/**
 * List snapshots
 */
export function futoBackupsGetSnapshots(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: ListSnapshotsResponseDto;
    }>(`/api/futo-backups/repository/${encodeURIComponent(id)}/snapshots`, {
        ...opts
    }));
}
/**
 * Prune a repository
 */
export function futoBackupsPruneRepository(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: JobResponseDto;
    }>(`/api/futo-backups/repository/${encodeURIComponent(id)}/snapshots/prune`, {
        ...opts,
        method: "POST"
    }));
}
/**
 * Restore a snapshot
 */
export function futoBackupsRestoreSnapshot(id: string, snapshot: string, repositorySnapshotRestoreRequestDto: RepositorySnapshotRestoreRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: JobResponseDto;
    }>(`/api/futo-backups/repository/${encodeURIComponent(id)}/snapshots/${encodeURIComponent(snapshot)}`, oazapfts.json({
        ...opts,
        method: "POST",
        body: repositorySnapshotRestoreRequestDto
    })));
}
/**
 * Delete a snapshot
 */
export function futoBackupsForgetSnapshot(id: string, snapshot: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: ListSnapshotsResponseDto;
    }>(`/api/futo-backups/repository/${encodeURIComponent(id)}/snapshots/${encodeURIComponent(snapshot)}`, {
        ...opts,
        method: "DELETE"
    }));
}
/**
 * Restore from snapshot
 */
export function futoBackupsRestoreFromPoint(id: string, snapshot: string, backend: string, repositorySnapshotRestoreFromPointRequestDto: RepositorySnapshotRestoreFromPointRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: JobResponseDto;
    }>(`/api/futo-backups/repository/${encodeURIComponent(id)}/snapshots/${encodeURIComponent(snapshot)}/restore-from-point${QS.query(QS.explode({
        backend
    }))}`, oazapfts.json({
        ...opts,
        method: "POST",
        body: repositorySnapshotRestoreFromPointRequestDto
    })));
}
/**
 * List snapshot files
 */
export function futoBackupsGetSnapshotListing(id: string, snapshot: string, { path }: {
    path?: string;
} = {}, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: FilesystemListingResponseDto;
    }>(`/api/futo-backups/repository/${encodeURIComponent(id)}/snapshots/${encodeURIComponent(snapshot)}/listing${QS.query(QS.explode({
        path
    }))}`, {
        ...opts
    }));
}
/**
 * List restic endpoints
 */
export function futoBackupsGetResticEndpoints(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: ResticEndpointListResponseDto;
    }>("/api/futo-backups/restic-endpoint", {
        ...opts
    }));
}
/**
 * Create a restic endpoint
 */
export function futoBackupsCreateResticEndpoint(resticEndpointCreateRequestDto: ResticEndpointCreateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: ResticEndpointSecretResponseDto;
    }>("/api/futo-backups/restic-endpoint", oazapfts.json({
        ...opts,
        method: "POST",
        body: resticEndpointCreateRequestDto
    })));
}
/**
 * List repositories a restic endpoint can serve
 */
export function futoBackupsGetResticEndpointRepositories(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: ResticEndpointRepositoryListResponseDto;
    }>("/api/futo-backups/restic-endpoint/repositories", {
        ...opts
    }));
}
/**
 * Rotate a restic endpoint secret
 */
export function futoBackupsRotateResticEndpointSecret(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: ResticEndpointSecretResponseDto;
    }>(`/api/futo-backups/restic-endpoint/${encodeURIComponent(id)}/secret`, {
        ...opts,
        method: "POST"
    }));
}
/**
 * Delete a restic endpoint
 */
export function futoBackupsRemoveResticEndpoint(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/futo-backups/restic-endpoint/${encodeURIComponent(id)}`, {
        ...opts,
        method: "DELETE"
    }));
}
/**
 * Create a schedule
 */
export function futoBackupsCreateSchedule(scheduleCreateRequestDto: ScheduleCreateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: ScheduleCreateResponseDto;
    }>("/api/futo-backups/schedule", oazapfts.json({
        ...opts,
        method: "POST",
        body: scheduleCreateRequestDto
    })));
}
/**
 * List schedules
 */
export function futoBackupsGetSchedules(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: ScheduleListResponseDto;
    }>("/api/futo-backups/schedule", {
        ...opts
    }));
}
/**
 * Update a schedule
 */
export function futoBackupsUpdateSchedule(id: string, scheduleUpdateRequestDto: ScheduleUpdateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: ScheduleUpdateResponseDto;
    }>(`/api/futo-backups/schedule/${encodeURIComponent(id)}`, oazapfts.json({
        ...opts,
        method: "PATCH",
        body: scheduleUpdateRequestDto
    })));
}
/**
 * Delete a schedule
 */
export function futoBackupsRemoveSchedule(id: string, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/futo-backups/schedule/${encodeURIComponent(id)}`, {
        ...opts,
        method: "DELETE"
    }));
}
/**
 * Get the current speed test
 */
export function futoBackupsGetSpeedTest(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: SpeedTestStatusResponseDto;
    }>("/api/futo-backups/speed-test", {
        ...opts
    }));
}
/**
 * Start a speed test
 */
export function futoBackupsStartSpeedTest(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 201;
        data: SpeedTestDto;
    }>("/api/futo-backups/speed-test", {
        ...opts,
        method: "POST"
    }));
}
/**
 * Cancel the current speed test
 */
export function futoBackupsCancelSpeedTest(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText("/api/futo-backups/speed-test", {
        ...opts,
        method: "DELETE"
    }));
}
/**
 * List speed test results
 */
export function futoBackupsGetSpeedTestResults(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: SpeedTestListResponseDto;
    }>("/api/futo-backups/speed-test/results", {
        ...opts
    }));
}
/**
 * Get a speed test image
 */
export function futoBackupsGetSpeedTestImage(id: string, { theme }: {
    theme?: SpeedTestImageTheme;
} = {}, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchBlob<{
        status: 200;
        data: Blob;
    }>(`/api/futo-backups/speed-test/results/${encodeURIComponent(id)}/image${QS.query(QS.explode({
        theme
    }))}`, {
        ...opts
    }));
}
/**
 * Get support mode
 */
export function futoBackupsGetSupportMode(opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: SupportModeResponseDto;
    }>("/api/futo-backups/support-mode", {
        ...opts
    }));
}
/**
 * Update support mode
 */
export function futoBackupsUpdateSupportMode(supportModeUpdateRequestDto: SupportModeUpdateRequestDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: SupportModeResponseDto;
    }>("/api/futo-backups/support-mode", oazapfts.json({
        ...opts,
        method: "PUT",
        body: supportModeUpdateRequestDto
    })));
}
/**
 * Get announcements
 */
export function futoBackupsGetAnnouncements(app: AnnouncementHost, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: AnnouncementListResponseDto;
    }>(`/api/futo-backups/announcements${QS.query(QS.explode({
        app
    }))}`, {
        ...opts
    }));
}
