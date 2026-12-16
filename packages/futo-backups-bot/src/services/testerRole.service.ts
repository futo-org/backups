import { LoggerRepository } from '@common/server/otel';
import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { env } from 'src/env.js';
import { Messages } from 'src/messages.js';
import { DiscordRepository, RoleGrant } from 'src/repositories/discord.repository.js';
import { YuccaApiRepository } from 'src/repositories/yuccaApi.repository.js';

const ABSENT_RETRY_MS = 60 * 60 * 1000;
const WELCOME_MENTION_LIMIT = 50;

const pick = <T>(items: T[]): T => items[Math.floor(Math.random() * items.length)];
const listFormat = new Intl.ListFormat('en', { type: 'conjunction' });

@Injectable()
export class TesterRoleService {
  private readonly absentUntil = new Map<string, number>();
  private readonly unwelcomed = new Set<string>();

  constructor(
    private readonly logger: LoggerRepository,
    private readonly discord: DiscordRepository,
    private readonly api: YuccaApiRepository,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE, { waitForCompletion: true })
  async syncTesters(): Promise<void> {
    if (!this.discord.enabled || !env.DISCORD_TESTER_ROLE_ID || !env.INTERNAL_SECRET) {
      return;
    }
    const pending = await this.api.listPendingTesters().catch((error: unknown) => {
      this.logger.warn(error, 'could not list the pending Discord testers');
      return [];
    });

    const settled: string[] = [];
    const newTesters: string[] = [];
    for (const discordUserId of pending.filter((id) => (this.absentUntil.get(id) ?? 0) <= Date.now())) {
      const grant = await this.grant(discordUserId);
      if (grant === 'not-member') {
        this.absentUntil.set(discordUserId, Date.now() + ABSENT_RETRY_MS);
        continue;
      }
      if (!grant) {
        continue;
      }
      this.absentUntil.delete(discordUserId);
      if (grant === 'granted' || this.unwelcomed.has(discordUserId)) {
        newTesters.push(discordUserId);
      } else {
        settled.push(discordUserId);
      }
    }

    for (const discordUserId of [...settled, ...(await this.welcome(newTesters))]) {
      await this.api
        .markTesterRoleGranted(discordUserId)
        .catch((error: unknown) => this.logger.warn(error, `could not record the tester role for ${discordUserId}`));
    }
  }

  private grant(discordUserId: string): Promise<RoleGrant | null> {
    return this.discord.grantRoleToMember(discordUserId, env.DISCORD_TESTER_ROLE_ID).catch((error: unknown) => {
      this.logger.warn(error, `could not grant the tester role to ${discordUserId}`);
      return null;
    });
  }

  private async welcome(discordUserIds: string[]): Promise<string[]> {
    if (!env.DISCORD_TESTER_CHANNEL_ID) {
      return discordUserIds;
    }
    const welcomed: string[] = [];
    for (let start = 0; start < discordUserIds.length; start += WELCOME_MENTION_LIMIT) {
      const users = discordUserIds.slice(start, start + WELCOME_MENTION_LIMIT);
      const who = listFormat.format(users.map((id) => `<@${id}>`));
      const content = pick(users.length === 1 ? Messages.testerWelcomes : Messages.testerGroupWelcomes)(who);
      try {
        await this.discord.sendMessage(env.DISCORD_TESTER_CHANNEL_ID, {
          content,
          allowedMentions: { users, parse: [] },
        });
        welcomed.push(...users);
        for (const id of users) {
          this.unwelcomed.delete(id);
        }
      } catch (error) {
        this.logger.warn(error, 'could not welcome the new testers');
        for (const id of users) {
          this.unwelcomed.add(id);
        }
      }
    }
    return welcomed;
  }
}
