import { featureFlagByKey, featureFlagDefs, resolveFeatures, testingGroupGrants } from '@common/server';
import { LoggerRepository, WideContextRepository } from '@common/server/otel';
import { BadRequestException, Injectable } from '@nestjs/common';
import {
  FeatureEnableBatchRequestDto,
  FeatureEnableBatchResponseDto,
  FeatureFlagListResponseDto,
  FeatureOverrideSetRequestDto,
  FeatureUsersResponseDto,
  UserFeaturesResponseDto,
} from 'src/dto/admin/features.dto.js';
import { AuthDto } from 'src/dto/auth.dto.js';
import { FeatureFlagRepository } from 'src/repositories/featureFlag.repository.js';
import { TestingGroupRepository } from 'src/repositories/testingGroup.repository.js';

@Injectable()
export class FeaturesService {
  constructor(
    private readonly logger: LoggerRepository,
    private readonly wideContext: WideContextRepository,
    private readonly featureFlags: FeatureFlagRepository,
    private readonly testingGroups: TestingGroupRepository,
  ) {}

  async list(): Promise<FeatureFlagListResponseDto> {
    const countRows = await this.featureFlags.countsByFlag();
    const counts = new Map(countRows.map((row) => [row.flag, Number(row.count)]));
    return {
      flags: featureFlagDefs().map((def) => ({ ...def, overrides: counts.get(def.key) ?? 0 })),
    };
  }

  async getForUser(userId: string): Promise<UserFeaturesResponseDto> {
    const [overrides, testingGroups] = await Promise.all([
      this.featureFlags.getByUser(userId),
      this.testingGroups.listForUser(userId),
    ]);
    return {
      features: resolveFeatures(overrides, testingGroups),
      overrides,
      testingGroups: testingGroups.map((group) => ({
        id: group.id,
        name: group.name,
        grantedFlags: featureFlagDefs()
          .filter((flag) => testingGroupGrants(group, flag))
          .map((flag) => flag.key),
      })),
    };
  }

  private assertKnownFlag(flag: string) {
    if (!featureFlagByKey(flag)) {
      throw new BadRequestException(`Unknown feature flag '${flag}'`);
    }
  }

  async set(auth: AuthDto, userId: string, flag: string, dto: FeatureOverrideSetRequestDto) {
    this.assertKnownFlag(flag);
    const override = await this.featureFlags.upsert(userId, flag, dto.value, auth.sub, dto.reason);
    this.wideContext.assignContext({ featureFlag: { flag, userId, value: dto.value, setBy: auth.sub } });
    this.logger.info(`Feature '${flag}' set to ${dto.value} for user ${userId} by ${auth.sub}`);
    return override;
  }

  async clear(auth: AuthDto, userId: string, flag: string): Promise<void> {
    await this.featureFlags.delete(userId, flag);
    this.logger.info(`Feature '${flag}' override cleared for user ${userId} by ${auth.sub}`);
  }

  async listUsers(flag: string): Promise<FeatureUsersResponseDto> {
    this.assertKnownFlag(flag);
    return { items: await this.featureFlags.listByFlag(flag) };
  }

  async enableBatch(
    auth: AuthDto,
    flag: string,
    dto: FeatureEnableBatchRequestDto,
  ): Promise<FeatureEnableBatchResponseDto> {
    this.assertKnownFlag(flag);
    const users = await this.featureFlags.usersWithoutOverride(flag, dto.count);

    const enabled = [];
    for (const user of users) {
      const override = await this.featureFlags.upsert(user.id, flag, true, auth.sub, 'enable-batch');
      enabled.push({
        userId: user.id,
        email: user.email,
        value: override.value,
        setBy: override.setBy,
        reason: override.reason,
        updatedAt: override.updatedAt,
      });
    }

    this.logger.info(`Feature '${flag}' batch-enabled for ${enabled.length} users by ${auth.sub}`);
    return { enabled };
  }
}
