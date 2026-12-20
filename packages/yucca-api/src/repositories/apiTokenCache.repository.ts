import { Injectable } from '@nestjs/common';
import { LRUCache } from 'lru-cache';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import { apiEnv } from 'src/env.api.js';

export type CachedApiToken = {
  id: string;
  auth: AuthDto;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  lastUsedIp: string | null;
};

@Injectable()
export class ApiTokenCacheRepository {
  private readonly cache = new LRUCache<string, CachedApiToken>({
    max: 10_000,
    ttl: apiEnv.API_TOKEN_CACHE_TTL.toMillis(),
  });

  get(tokenHash: string) {
    return this.cache.get(tokenHash);
  }

  set(tokenHash: string, token: CachedApiToken) {
    const ttl = token.expiresAt ? Math.min(token.expiresAt.getTime() - Date.now(), this.cache.ttl) : this.cache.ttl;
    if (ttl > 0) {
      this.cache.set(tokenHash, token, { ttl });
    }
  }

  delete(tokenHash: string) {
    this.cache.delete(tokenHash);
  }
}
