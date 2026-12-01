import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Selectable } from 'kysely';
import { createHash, randomBytes } from 'node:crypto';
import {
  ApiKeyCreateRequestDto,
  ApiKeyCreateResponseDto,
  ApiKeyDto,
  ApiKeyListResponseDto,
} from '../dto/apiKey.dto.js';
import { ApiKeyRepository } from '../repositories/apiKey.repository.js';
import { LoggingRepository } from '../repositories/logging.repository.js';
import { ModuleConfigRepository } from '../repositories/moduleConfig.repository.js';
import { ApiKeyTable } from '../schema/tables/apiKey.table.js';
import { type CloudConfiguration, type Session, SessionService } from './session.service.js';
import { TelemetryService } from './telemetry.service.js';

const API_KEY_PREFIX = 'fbk_';
const DISPLAYED_PREFIX_LENGTH = API_KEY_PREFIX.length + 8;
const LAST_USED_RESOLUTION_MS = 60_000;

const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

const toDto = (apiKey: Selectable<ApiKeyTable>): ApiKeyDto => ({
  id: apiKey.id,
  name: apiKey.name,
  prefix: apiKey.prefix,
  createdAt: apiKey.createdAt.toISOString(),
  lastUsedAt: apiKey.lastUsedAt?.toISOString(),
});

@Injectable()
export class ApiKeyService {
  constructor(
    private readonly logger: LoggingRepository,
    private readonly repository: ApiKeyRepository,
    private readonly telemetry: TelemetryService,
    private readonly moduleConfig: ModuleConfigRepository,
    private readonly session: SessionService,
  ) {
    this.logger.setContext(ApiKeyService.name);
  }

  async getApiKeys(): Promise<ApiKeyListResponseDto> {
    this.assertAvailable();
    const keys = await this.repository.getAll();
    return { keys: keys.map((key) => toDto(key)) };
  }

  async createApiKey(dto: ApiKeyCreateRequestDto): Promise<ApiKeyCreateResponseDto> {
    this.assertAvailable();

    const cloud = await this.session.cloudConfiguration();
    const userId = cloud?.userId;
    if (!userId) {
      throw new BadRequestException('Connect this instance to a FUTO Backups account before creating API keys');
    }

    const secret = `${API_KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
    const key = await this.repository.create({
      name: dto.name,
      userId,
      keyHash: hashKey(secret),
      prefix: secret.slice(0, DISPLAYED_PREFIX_LENGTH),
    });

    this.telemetry.submitStructuredLog('Created API key', { apiKeyId: key.id });

    return { key: toDto(key), secret };
  }

  async removeApiKey(id: string): Promise<void> {
    this.assertAvailable();
    if (!(await this.repository.remove(id))) {
      throw new NotFoundException('API key not found');
    }

    this.telemetry.submitStructuredLog('Removed API key', { apiKeyId: id });
  }

  private assertAvailable() {
    if (this.moduleConfig.get().requireSession !== true) {
      throw new NotFoundException('API keys are only available when this instance requires sign-in');
    }
  }

  async authenticate(
    authorization: string | undefined,
    configuration: CloudConfiguration | undefined,
  ): Promise<Session | undefined> {
    const token = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!token?.startsWith(API_KEY_PREFIX) || !configuration?.userId) {
      return;
    }

    const key = await this.repository.getByHash(hashKey(token));
    if (!key || key.userId !== configuration.userId) {
      return;
    }

    const now = new Date();
    if (!key.lastUsedAt || now.getTime() - key.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS) {
      this.repository
        .touch(key.id, now)
        .catch((error: unknown) => this.logger.warn('Failed to record API key use', error));
    }

    return { userId: configuration.userId, apiKeyId: key.id };
  }
}
