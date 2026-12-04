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
export type AuthDto = {
    id: string;
    name: string;
    email: string;
    sessionId: string;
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
    /** immich | standalone | restic | macos | windows */
    connectionType?: string;
    /** Instance name, e.g. a hostname */
    connectionName?: string;
    /** Connection this client was signed in to before; reused, and renamed to `connectionName`, when it belongs to the same user and type */
    connectionId?: string;
    /** Repositories this client backs up to; a same-type connection holding them is kept, and empty duplicates are merged into it */
    repositoryIds?: string[];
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
    "type": "immich" | "standalone" | "restic" | "macos" | "windows";
    name: string;
    createdAt: string;
    lastSeenAt: string | null;
    repositoryCount: number;
    /** Devices signed in to this connection; deleting it while any are requires `force`, which signs them out. */
    sessionCount: number;
    /** A device signed in to this connection was seen recently; force-deleting it also requires `confirmInUse`. */
    inUse: boolean;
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
    "type": "immich" | "standalone" | "restic" | "macos" | "windows";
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
export type ConnectionAdoptSkipReason = "NOT_FOUND" | "OTHER_CONNECTION_TYPE";
export type ConnectionAdoptResponseDto = {
    /** Repositories now on this connection, including those already on it */
    adopted: string[];
    /** Repositories left where they were */
    skipped: {
        id: string;
        reason: ConnectionAdoptSkipReason;
    }[];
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
};
export type ConnectionBackupNotificationsDto = {
    connectionId: string;
    connectionName: string;
    connectionType: "immich" | "standalone" | "restic" | "macos" | "windows";
    /** Null when the connection uses the defaults. */
    "override": (BackupNotificationPreferencesDto) | null;
};
export type BackupNotificationSettingsDto = {
    /** Where notifications are sent. */
    email: string;
    /** Email delivery is configured on this deployment. */
    emailEnabled: boolean;
    defaults: BackupNotificationPreferencesDto;
    connections: ConnectionBackupNotificationsDto[];
};
export type RepositoryCreateRequestDto = {
    name: string;
    worm: boolean;
    /** Internal site code from /meta; defaults to default_site */
    site?: string;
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
export type EmailSubscriptionDto = {
    email: string;
    /** Whether marketing email reaches this address */
    subscribed: boolean;
    /** Email to this address bounced, so nothing is sent to it */
    bounced: boolean;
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
export function deleteConnection(id: string, { force, confirmInUse }: {
    force?: boolean;
    confirmInUse?: boolean;
} = {}, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchText(`/api/connections/${encodeURIComponent(id)}${QS.query(QS.explode({
        force,
        confirmInUse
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
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: ConnectionAdoptResponseDto;
    }>(`/api/connections/${encodeURIComponent(id)}/adopt`, oazapfts.json({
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
export function updateBackupNotificationDefaults(backupNotificationPreferencesDto: BackupNotificationPreferencesDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BackupNotificationSettingsDto;
    }>("/api/notifications/backups/defaults", oazapfts.json({
        ...opts,
        method: "PUT",
        body: backupNotificationPreferencesDto
    })));
}
export function updateConnectionBackupNotifications(connectionId: string, backupNotificationPreferencesDto: BackupNotificationPreferencesDto, opts?: Oazapfts.RequestOpts) {
    return oazapfts.ok(oazapfts.fetchJson<{
        status: 200;
        data: BackupNotificationSettingsDto;
    }>(`/api/notifications/backups/connections/${encodeURIComponent(connectionId)}`, oazapfts.json({
        ...opts,
        method: "PUT",
        body: backupNotificationPreferencesDto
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
