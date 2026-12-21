import { resolveFeatures } from '@common/server';
import { WideContextRepository } from '@common/server/otel';
import { BadRequestException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import {
  ApiTokenCreateRequestDto,
  ApiTokenCreateResponseDto,
  ApiTokenDto,
  ApiTokenListResponseDto,
  ApiTokenRotateRequestDto,
  ApiTokenUpdateRequestDto,
} from 'src/dto/api/apiToken.dto.js';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import { ApiTokenScope } from 'src/enum.js';
import { ApiTokenRepository } from 'src/repositories/apiToken.repository.js';
import { ApiTokenCacheRepository, CachedApiToken } from 'src/repositories/apiTokenCache.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { normalizeScopes } from 'src/utils/apiToken.js';

export const API_TOKEN_PREFIX = 'fbt_';
export const MAX_API_TOKENS_PER_USER = 50;

const DISPLAYED_PREFIX_LENGTH = API_TOKEN_PREFIX.length + 8;
const LAST_USED_INTERVAL_MS = 300_000;

type ApiTokenRow = Awaited<ReturnType<ApiTokenRepository['getByUser']>>[number];

const toDto = ({ scopes, ...token }: ApiTokenRow): ApiTokenDto => ({
  ...token,
  scopes: scopes as ApiTokenScope[],
});

const isExpired = (expiresAt: Date | null) => expiresAt !== null && expiresAt.getTime() <= Date.now();

const assertFutureExpiry = (expiresAt: Date | null) => {
  if (isExpired(expiresAt)) {
    throw new BadRequestException('The expiration date must be in the future');
  }
};

export const isApiToken = (value: string) => value.startsWith(API_TOKEN_PREFIX);

@Injectable()
export class ApiTokenService {
  constructor(
    private readonly apiTokens: ApiTokenRepository,
    private readonly cache: ApiTokenCacheRepository,
    private readonly crypto: CryptoRepository,
    private readonly wideContext: WideContextRepository,
  ) {}

  async list(auth: AuthDto): Promise<ApiTokenListResponseDto> {
    const tokens = await this.apiTokens.getByUser(auth.id);
    return { tokens: tokens.map((token) => toDto(token)) };
  }

  async create(auth: AuthDto, dto: ApiTokenCreateRequestDto): Promise<ApiTokenCreateResponseDto> {
    assertFutureExpiry(dto.expiresAt);

    const { secret, tokenHash, prefix } = this.generateSecret();
    const token = await this.apiTokens.createWithinLimit(
      {
        userId: auth.id,
        name: dto.name,
        tokenHash,
        prefix,
        scopes: normalizeScopes(dto.scopes),
        expiresAt: dto.expiresAt,
      },
      MAX_API_TOKENS_PER_USER,
    );
    if (!token) {
      throw new BadRequestException(`An account can have at most ${MAX_API_TOKENS_PER_USER} API tokens`);
    }

    return { token: toDto(token), secret };
  }

  async update(auth: AuthDto, id: string, dto: ApiTokenUpdateRequestDto): Promise<ApiTokenDto> {
    const token = await this.apiTokens.renameOwned(auth.id, id, dto.name);
    if (!token) {
      throw new NotFoundException(`No API token with id ${id}`);
    }
    return toDto(token);
  }

  async rotate(auth: AuthDto, id: string, dto: ApiTokenRotateRequestDto): Promise<ApiTokenCreateResponseDto> {
    assertFutureExpiry(dto.expiresAt);

    const { secret, tokenHash, prefix } = this.generateSecret();
    const rotated = await this.apiTokens.rotateOwned(auth.id, id, { tokenHash, prefix, expiresAt: dto.expiresAt });
    if (!rotated) {
      throw new NotFoundException(`No API token with id ${id}`);
    }
    this.cache.delete(rotated.previousTokenHash);

    return { token: toDto(rotated.token), secret };
  }

  async revoke(auth: AuthDto, id: string): Promise<void> {
    const tokenHash = await this.apiTokens.deleteOwned(auth.id, id);
    if (!tokenHash) {
      throw new NotFoundException(`No API token with id ${id}`);
    }
    this.cache.delete(tokenHash);
  }

  async authenticate(secret: string, ip: string | null): Promise<AuthDto> {
    const tokenHash = this.crypto.sha256Hex(secret);
    const token = this.cache.get(tokenHash) ?? (await this.load(tokenHash));
    if (!token) {
      throw new UnauthorizedException('Invalid API token');
    }

    if (isExpired(token.expiresAt)) {
      this.cache.delete(tokenHash);
      throw new UnauthorizedException('API token has expired');
    }

    this.wideContext.addContext('customerId', token.auth.id);
    this.wideContext.addContext('apiTokenId', token.id);

    await this.recordUse(token, ip);

    return token.auth;
  }

  private generateSecret() {
    const secret = `${API_TOKEN_PREFIX}${this.crypto.randomHex(32)}`;
    return { secret, tokenHash: this.crypto.sha256Hex(secret), prefix: secret.slice(0, DISPLAYED_PREFIX_LENGTH) };
  }

  private async load(tokenHash: string): Promise<CachedApiToken | undefined> {
    const row = await this.apiTokens.getByHash(tokenHash);
    if (!row) {
      return;
    }

    const { apiTokenId, scopes, expiresAt, lastUsedAt, lastUsedIp, featureOverrides, testingGroups, ...user } = row;
    const token: CachedApiToken = {
      id: apiTokenId,
      auth: {
        ...user,
        sessionId: null,
        apiTokenId,
        scopes: scopes as ApiTokenScope[],
        connectionId: null,
        features: resolveFeatures(featureOverrides, testingGroups),
      },
      expiresAt,
      lastUsedAt,
      lastUsedIp,
    };

    this.cache.set(tokenHash, token);

    return token;
  }

  private async recordUse(token: CachedApiToken, ip: string | null) {
    const stale = !token.lastUsedAt || Date.now() - token.lastUsedAt.getTime() > LAST_USED_INTERVAL_MS;
    if (!stale && (ip === null || ip === token.lastUsedIp)) {
      return;
    }

    await this.apiTokens.touch(token.id, ip);
    token.lastUsedAt = new Date();
    token.lastUsedIp = ip;
  }
}
