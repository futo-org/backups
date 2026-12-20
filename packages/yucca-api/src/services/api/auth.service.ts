import { connectionTypeFlag, isConnectionType, resolveFeatures } from '@common/server';
import { LoggerRepository, WideContextRepository } from '@common/server/otel';
import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { parse } from 'cookie';
import { EventIterator } from 'event-iterator';
import { Request } from 'express';
import { IncomingHttpHeaders } from 'node:http';
import * as client from 'openid-client';
import { UserInfoResponse } from 'openid-client';
import { from } from 'rxjs';
import {
  AuthDto,
  DeviceFlowIdentityPollRequestDto,
  DeviceFlowPollDto,
  DeviceFlowPollRequestDto,
  DeviceFlowStartDto,
} from 'src/dto/api/auth.dto.js';
import { TicketCreateRequestDto, TicketCreateResponseDto, TicketDto } from 'src/dto/api/ticket.dto.js';
import { CookieName, DeviceFlowEventType, DeviceFlowFailureReason, DeviceFlowPollStatus } from 'src/enum.js';
import { apiEnv } from 'src/env.api.js';
import { ConnectionRepository } from 'src/repositories/connection.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { InviteCodeRepository } from 'src/repositories/inviteCode.repository.js';
import { OidcRepository } from 'src/repositories/oidc.repository.js';
import { RepositoryRepository } from 'src/repositories/repository.repository.js';
import { SessionRepository } from 'src/repositories/session.repository.js';
import { TicketRepository, TicketTarget } from 'src/repositories/ticket.repository.js';
import { RegistrationRepositories, UserRepository } from 'src/repositories/user.repository.js';
import { UserAllowlistRepository } from 'src/repositories/userAllowlist.repository.js';
import { TicketAction } from 'src/schema/enum.js';
import { ApiTokenService, isApiToken } from 'src/services/api/apiToken.service.js';
import {
  ConnectionHasWriteOnceRepositoriesException,
  FeatureNotEnabledException,
  TicketRequiredException,
  UnsupportedConnectionTypeException,
} from 'src/utils/exceptions.js';

import { requireSession } from 'src/utils/apiToken.js';
import { isInAppPath } from 'src/utils/redirect.js';
import { ensureOwned } from 'src/utils/repository.js';

const hasText = (value: unknown) => typeof value === 'string' && value.trim() !== '';

const ACTIVITY_INTERVAL_MS = 300_000;

export type ClientInfo = { ip: string | null; userAgent: string | null };

export const clientInfo = (headers: IncomingHttpHeaders, ip: string | null): ClientInfo => ({
  ip,
  userAgent: headers['user-agent']?.slice(0, 512) || null,
});

const sessionActivity = (client?: ClientInfo) =>
  client ? { lastSeenAt: new Date(), lastSeenIp: client.ip, userAgent: client.userAgent } : {};

const isStale = (seenAt: Date | null) => !seenAt || Date.now() - seenAt.getTime() > ACTIVITY_INTERVAL_MS;

@Injectable()
export class AuthService {
  constructor(
    private readonly logger: LoggerRepository,
    private readonly oidc: OidcRepository,
    private readonly user: UserRepository,
    private readonly crypto: CryptoRepository,
    private readonly session: SessionRepository,
    private readonly wideContext: WideContextRepository,
    private readonly connection: ConnectionRepository,
    private readonly ticket: TicketRepository,
    private readonly repository: RepositoryRepository,
    private readonly apiTokens: ApiTokenService,
  ) {}

  async authenticate(headers: IncomingHttpHeaders, ip: string | null = null): Promise<AuthDto> {
    const bearer = headers.authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (bearer && isApiToken(bearer)) {
      return this.apiTokens.authenticate(bearer, ip);
    }

    const cookies = parse(headers.cookie ?? '');
    const accessToken = cookies[CookieName.AccessToken];

    if (!accessToken) {
      throw new UnauthorizedException(`Missing ${CookieName.AccessToken} cookie`);
    }

    const row = await this.user.getByAccessToken(accessToken);
    if (!row) {
      throw new UnauthorizedException(`Invalid access token`);
    }

    this.wideContext.addContext('customerId', row.id);

    const { connectionLastSeenAt, sessionLastSeenAt, sessionLastSeenIp, featureOverrides, testingGroups, ...user } =
      row;

    if (user.connectionId && isStale(connectionLastSeenAt)) {
      await this.connection.touchLastSeen(user.connectionId);
    }

    if (isStale(sessionLastSeenAt) || (ip !== null && ip !== sessionLastSeenIp)) {
      const client = clientInfo(headers, ip);
      await this.session.touch(user.sessionId, { lastSeenIp: client.ip, userAgent: client.userAgent });
    }

    return { ...user, apiTokenId: null, scopes: null, features: resolveFeatures(featureOverrides, testingGroups) };
  }

  async logout(auth: AuthDto): Promise<URL | void> {
    const url = this.oidc.logout();
    await this.session.delete(requireSession(auth));
    return url;
  }

  async oidcAuthorize(
    codeChallenge?: string,
    state?: string,
  ): Promise<{ redirectTo: string; state: string; codeVerifier?: string }> {
    const { redirectTo, state: newState, codeVerifier } = await this.oidc.authorize(codeChallenge, state);
    return { redirectTo: redirectTo.href, state: newState, codeVerifier };
  }

  async oidcCallback(request: Request, client?: ClientInfo): Promise<{ redirectTo: string; accessToken: string }> {
    const redirectUri = new URL(apiEnv.OIDC_REDIRECT_URI);
    const url = new URL(`${redirectUri.origin}${request.originalUrl}`);

    const error = url.searchParams.get('error');

    if (error !== null) {
      throw new BadRequestException(`OIDC error: ${url.searchParams.get('error_description') ?? error}`);
    }

    const cookies = parse(request.headers.cookie || '');
    const {
      [CookieName.OidcState]: expectedState,
      [CookieName.OidcCodeVerifier]: codeVerifier,
      [CookieName.InviteCode]: inviteCode,
      [CookieName.DiscordInvite]: discordInvite,
      [CookieName.FamilyInvite]: familyInvite,
      [CookieName.RedirectPath]: redirectPath,
    } = cookies;

    if (!expectedState) {
      throw new BadRequestException('missing expectedState');
    }

    if (!codeVerifier) {
      throw new BadRequestException('missing codeVerifier');
    }

    if (url.searchParams.get('state') !== expectedState) {
      throw new BadRequestException('state mismatch');
    }

    if (!url.searchParams.get('code')) {
      throw new BadRequestException('missing code');
    }

    const claims = await this.oidc.callback(url, expectedState, codeVerifier);

    if (!claims) {
      throw new InternalServerErrorException('no id token received');
    }

    this.wideContext.assignContext({ claims });

    const user = await this.getOrCreateUser(claims, inviteCode, discordInvite, familyInvite);

    this.wideContext.addContext('customerId', user.id);

    const accessToken = this.crypto.randomHex(32);

    await this.session.create({
      userId: user.id,
      accessToken,
      kind: 'web',
      ...sessionActivity(client),
    });

    if (user.joinedFamily) {
      return { redirectTo: '/dashboard/family', accessToken };
    }

    return {
      redirectTo: redirectPath && isInAppPath(redirectPath) ? redirectPath : '/',
      accessToken,
    };
  }

  async createTicket(auth: AuthDto, dto: TicketCreateRequestDto): Promise<TicketCreateResponseDto> {
    if (dto.repositoryId !== undefined) {
      ensureOwned(await this.repository.find(dto.repositoryId), auth.id, dto.repositoryId);
    }
    if (dto.connectionId !== undefined) {
      await this.ensureDeletableConnection(auth, dto.connectionId);
    }

    const oidcState = this.crypto.randomHex(32);
    const oidcCodeVerifier = client.randomPKCECodeVerifier();

    await this.ticket.create({
      token: this.crypto.randomHex(32),
      oidcState,
      oidcCodeVerifier,
      userId: auth.id,
      repositoryId: dto.repositoryId,
      connectionId: dto.connectionId,
      action: dto.action,
      expiresAt: new Date(Date.now() + apiEnv.TICKET_TTL.toMillis()),
    });

    const { redirectTo } = await this.oidc.authorizeTicket(oidcState, oidcCodeVerifier, auth.email);

    return { redirectTo: redirectTo.href };
  }

  private async ensureDeletableConnection(auth: AuthDto, connectionId: string) {
    const connection = await this.connection.getById(connectionId);
    if (connection?.userId !== auth.id) {
      throw new NotFoundException(`No connection with id ${connectionId}`);
    }
    if (await this.connection.hasWriteOnceRepositories(connectionId)) {
      throw new ConnectionHasWriteOnceRepositoriesException();
    }
  }

  async ticketCallback(request: Request): Promise<{ token: string; redirectTo: string }> {
    const redirectUri = new URL(apiEnv.OIDC_TICKET_REDIRECT_URI);
    const url = new URL(`${redirectUri.origin}${request.originalUrl}`);

    if (url.searchParams.has('error')) {
      throw new BadRequestException(`OIDC error: ${url.searchParams.get('error_description') ?? 'access denied'}`);
    }

    const oidcState = url.searchParams.get('state');
    if (!oidcState) {
      throw new BadRequestException('missing state');
    }

    const ticket = await this.ticket.getPending(oidcState);
    if (!ticket) {
      throw new BadRequestException('Confirmation flow has expired');
    }

    const { claims, accessToken } = await this.oidc.callbackTicket(url, oidcState, ticket.oidcCodeVerifier);

    if (!claims?.auth_time) {
      throw new InternalServerErrorException('no id token with auth_time received');
    }

    const createdAtSeconds = Math.floor(ticket.createdAt.getTime() / 1000);
    if (claims.auth_time < createdAtSeconds) {
      throw new UnauthorizedException('Session is older than ticket');
    }

    const user = await this.user.getBySub(claims.sub);
    if (user?.id !== ticket.userId) {
      throw new UnauthorizedException('Signed in as a different account');
    }

    await this.oidc.revoke(accessToken).catch((error: unknown) => {
      this.logger.warn({ error }, 'failed to revoke the ticket access token');
    });

    await this.ticket.activate(ticket.id);

    return { token: ticket.token, redirectTo: `/tickets/${ticket.id}` };
  }

  async getTicket(ticketId: string, headers: IncomingHttpHeaders): Promise<TicketDto> {
    const cookies = parse(headers.cookie ?? '');
    const token = cookies[CookieName.TicketToken] ?? '';

    const ticket = await this.ticket.getActive(ticketId, token);
    if (!ticket) {
      throw new BadRequestException('Confirmation flow has expired');
    }

    const { connectionId, connectionName, connectionSizeBytes, connectionRepositoryCount, ...rest } = ticket;
    if (connectionId === null) {
      return { ...rest, connection: null };
    }

    return {
      ...rest,
      metrics: null,
      meter: undefined,
      connection: {
        id: connectionId,
        name: connectionName ?? '',
        repositoryCount: Number(connectionRepositoryCount ?? 0),
        sizeBytes: Number(connectionSizeBytes ?? 0),
      },
    };
  }

  async spendTicket(action: TicketAction, target: TicketTarget, ticketId: string, headers: IncomingHttpHeaders) {
    const cookies = parse(headers.cookie ?? '');
    const token = cookies[CookieName.TicketToken] ?? '';

    const ticket = await this.ticket.spend(ticketId, token, action, target);
    if (!ticket) {
      throw new TicketRequiredException(action);
    }

    return ticket;
  }

  async getOrCreateUser(
    claims: Pick<UserInfoResponse, 'sub' | 'name' | 'given_name' | 'family_name' | 'email'>,
    inviteCode?: string,
    discordInvite?: string,
    familyInvite?: string,
  ) {
    if (typeof claims.email !== 'string') {
      throw new InternalServerErrorException('email is missing from claims');
    }

    const fullName = [claims.given_name, claims.family_name].filter((part) => hasText(part)).join(' ');
    const name = [claims.name, fullName].find((candidate) => hasText(candidate)) ?? claims.email;
    const identity = { sub: claims.sub, name, email: claims.email };
    return this.user.withRegistration(claims.sub, (repositories) =>
      this.registerUser(identity, repositories, inviteCode, discordInvite, familyInvite),
    );
  }

  private async registerUser(
    claims: { sub: string; name: string; email: string },
    repositories: RegistrationRepositories,
    inviteCode?: string,
    discordInvite?: string,
    familyInvite?: string,
  ) {
    const { user: users, allowlist, inviteCode: inviteCodes, discord, billingAccount } = repositories;
    let user = await users.getBySub(claims.sub);

    if (user) {
      if (user.disabled) {
        throw new UnauthorizedException('Account is disabled');
      }

      await users.update(user.id, {
        name: claims.name,
        email: claims.email,
      });
    }

    const invite = discordInvite ? await discord.consumeInviteRequest(discordInvite) : undefined;

    let joinedFamily = false;

    if (!user) {
      const family =
        familyInvite === undefined
          ? undefined
          : await billingAccount.getPendingInviteByTokenHash(this.crypto.sha256Hex(familyInvite), { forUpdate: true });

      const reusableInviteCodeId =
        invite || family
          ? undefined
          : await this.redeemInvite(claims.email.toLowerCase(), allowlist, inviteCodes, inviteCode);

      user = await users.create({
        sub: claims.sub,
        name: claims.name,
        email: claims.email,
      });

      if (reusableInviteCodeId) {
        await inviteCodes.recordRedemption(reusableInviteCodeId, user.id);
      }

      if (family) {
        await billingAccount.markInviteAccepted(family.id, user.id);
        await billingAccount.moveMember(user.id, family.billingAccountId);
        joinedFamily = true;
      }
    }

    await billingAccount.getOrCreateMembership(user.id);

    if (invite?.allowlistId) {
      await discord.linkDirect(user.id, invite.discordUserId, invite.discordUsername);
    }

    return joinedFamily ? { ...user, joinedFamily } : user;
  }

  private async redeemInvite(
    email: string,
    allowlist: UserAllowlistRepository,
    inviteCodes: InviteCodeRepository,
    inviteCode?: string,
  ): Promise<string | undefined> {
    const entry = await allowlist.getByEmail(email);
    if (entry?.invited && (entry.inviteUsed || (await allowlist.markUsed(entry.id)))) {
      return;
    }

    const code = inviteCode?.trim().toUpperCase();
    if (!code || (await allowlist.consumeInviteCode(code))) {
      return;
    }

    return inviteCodes.claim(code);
  }

  private async resolveDeviceConnection(
    userId: string,
    features: Record<string, boolean>,
    connectionType?: string,
    connectionName?: string,
  ): Promise<string> {
    if (!connectionType) {
      const connection = await this.connection.getOrCreateDefault(userId);
      return connection.id;
    }

    if (!isConnectionType(connectionType)) {
      throw new UnsupportedConnectionTypeException(connectionType);
    }

    const flag = connectionTypeFlag(connectionType);
    if (flag && !features[flag]) {
      throw new FeatureNotEnabledException(flag);
    }

    const name = connectionName?.trim() || connectionType;
    const existing = await this.connection.getByUserTypeClientName(userId, connectionType, name);
    const connection = existing ?? (await this.connection.create({ userId, type: connectionType, name }));
    return connection.id;
  }

  private async resolveDeviceUser(claims: client.IDToken | undefined) {
    if (!claims) {
      throw new InternalServerErrorException('no id token received');
    }

    this.wideContext.assignContext({ claims });

    const user = await this.getOrCreateUser(claims);

    this.wideContext.addContext('customerId', user.id);

    return user;
  }

  private async createDeviceSession(
    userId: string,
    connectionType?: string,
    connectionName?: string,
    client?: ClientInfo,
  ) {
    const [overrides, testingGroups] = await Promise.all([
      this.user.getFeatureOverrides(userId),
      this.user.getTestingGroupScopes(userId),
    ]);
    const connectionId = await this.resolveDeviceConnection(
      userId,
      resolveFeatures(overrides, testingGroups),
      connectionType,
      connectionName,
    );
    await this.connection.touchLastSeen(connectionId);

    const accessToken = this.crypto.randomHex(32);

    await this.session.create({
      userId,
      accessToken,
      connectionId,
      kind: 'device',
      ...sessionActivity(client),
    });

    return accessToken;
  }

  async oidcDeviceAuthorize(): Promise<DeviceFlowStartDto> {
    const { device_code, user_code, verification_uri, verification_uri_complete, expires_in, interval } =
      await this.oidc.initiateDeviceCode();

    return {
      deviceCode: device_code,
      userCode: user_code,
      verificationUri: verification_uri,
      verificationUriComplete: verification_uri_complete,
      expiresIn: expires_in,
      interval,
    };
  }

  async oidcDeviceToken(dto: DeviceFlowPollRequestDto, client?: ClientInfo): Promise<DeviceFlowPollDto> {
    const result = await this.pollDeviceCode(dto.deviceCode);
    if (result.status !== DeviceFlowPollStatus.Success || !result.userId) {
      return result;
    }

    try {
      const accessToken = await this.createDeviceSession(result.userId, dto.connectionType, dto.connectionName, client);
      return { ...result, accessToken };
    } catch (error) {
      return { status: DeviceFlowPollStatus.Failure, reason: this.deviceFlowFailureReason(error) };
    }
  }

  oidcDeviceIdentity(dto: DeviceFlowIdentityPollRequestDto): Promise<DeviceFlowPollDto> {
    return this.pollDeviceCode(dto.deviceCode);
  }

  private async pollDeviceCode(deviceCode: string): Promise<DeviceFlowPollDto> {
    try {
      const result = await this.oidc.pollDeviceCode(deviceCode);
      switch (result.status) {
        case 'pending': {
          return { status: DeviceFlowPollStatus.Pending };
        }
        case 'slow_down': {
          return { status: DeviceFlowPollStatus.SlowDown };
        }
        case 'expired': {
          return { status: DeviceFlowPollStatus.Failure, reason: DeviceFlowFailureReason.Expired };
        }
        case 'denied': {
          return { status: DeviceFlowPollStatus.Failure, reason: DeviceFlowFailureReason.AccessDenied };
        }
        case 'complete': {
          const user = await this.resolveDeviceUser(result.claims);
          return { status: DeviceFlowPollStatus.Success, userId: user.id };
        }
      }
    } catch (error) {
      return { status: DeviceFlowPollStatus.Failure, reason: this.deviceFlowFailureReason(error) };
    }
  }

  /**
   * @deprecated
   */
  private async runDeviceFlow(callback: (data: { userCode: string; verificationUri: string }) => void) {
    const { userCode, verificationUri, claims: pendingClaims } = await this.oidc.deviceFlow();

    callback({ userCode, verificationUri });

    const claims = await pendingClaims;

    return this.resolveDeviceUser(claims);
  }

  /**
   * @deprecated
   */
  async oidcDeviceFlowIdentity(
    callback: (data: { userCode: string; verificationUri: string }) => void,
  ): Promise<{ userId: string }> {
    const user = await this.runDeviceFlow(callback);

    return { userId: user.id };
  }

  /**
   * @deprecated
   */
  async oidcDeviceFlow(
    callback: (data: { userCode: string; verificationUri: string }) => void,
    connectionType?: string,
    connectionName?: string,
  ): Promise<{ accessToken: string; userId: string }> {
    const user = await this.runDeviceFlow(callback);
    const accessToken = await this.createDeviceSession(user.id, connectionType, connectionName);

    return {
      accessToken,
      userId: user.id,
    };
  }

  oidcDeviceFlowIdentityObservable() {
    return from(
      new EventIterator<MessageEvent>(
        (queue) =>
          void this.oidcDeviceFlowIdentity((data) =>
            queue.push({ data: { type: DeviceFlowEventType.Start, ...data } } as MessageEvent),
          )
            .then(({ userId }) => queue.push({ data: { type: DeviceFlowEventType.Success, userId } } as MessageEvent))
            .catch((error) => this.pushDeviceFlowFailure(queue, error))
            .finally(() => queue.stop()),
      ),
    );
  }

  oidcDeviceFlowObservable(connectionType?: string, connectionName?: string) {
    return from(
      new EventIterator<MessageEvent>(
        (queue) =>
          void this.oidcDeviceFlow(
            (data) =>
              queue.push({
                data: {
                  type: DeviceFlowEventType.Start,
                  ...data,
                },
              } as MessageEvent),
            connectionType,
            connectionName,
          )
            .then(({ accessToken, userId }) =>
              queue.push({ data: { type: DeviceFlowEventType.Success, accessToken, userId } } as MessageEvent),
            )
            .catch((error) => this.pushDeviceFlowFailure(queue, error))
            .finally(() => queue.stop()),
      ),
    );
  }

  private pushDeviceFlowFailure(queue: { push: (value: MessageEvent) => void }, error: unknown) {
    const reason = this.deviceFlowFailureReason(error);
    queue.push({ data: { type: DeviceFlowEventType.Failure, reason } } as MessageEvent);
  }

  private deviceFlowFailureReason(error: unknown) {
    this.wideContext.setErrorCause(error);
    this.logger.error('oidcDeviceFlow error:', error);

    if (error instanceof FeatureNotEnabledException) {
      return DeviceFlowFailureReason.FeatureNotEnabled;
    }

    if (error instanceof UnsupportedConnectionTypeException) {
      return DeviceFlowFailureReason.UnsupportedConnectionType;
    }

    return DeviceFlowFailureReason.Unknown;
  }
}
