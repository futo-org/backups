import { LoggerRepository } from '@common/server/otel';
import { Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ClerkWebhookEvent, parseClerkWebhookEvent } from 'src/dto/api/clerk.dto.js';
import { apiEnv } from 'src/env.api.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { isUniqueViolation } from 'src/utils/database.js';
import { SvixHeaders, verifySvixSignature } from 'src/utils/svix.js';

type ClerkUser = NonNullable<ClerkWebhookEvent['data']>;

const primaryEmail = ({ primary_email_address_id, email_addresses }: ClerkUser) =>
  email_addresses?.find(({ id }) => id === primary_email_address_id)?.email_address;

const fullName = ({ first_name, last_name }: ClerkUser) =>
  [first_name, last_name]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(' ');

@Injectable()
export class ClerkWebhookService {
  constructor(
    private readonly user: UserRepository,
    private readonly logger: LoggerRepository,
  ) {}

  async handleWebhook(headers: SvixHeaders, rawBody: Buffer | undefined): Promise<void> {
    if (!apiEnv.CLERK_WEBHOOK_SECRET) {
      throw new NotFoundException();
    }
    if (!rawBody || !verifySvixSignature(headers, rawBody, apiEnv.CLERK_WEBHOOK_SECRET)) {
      throw new UnauthorizedException('Invalid webhook signature');
    }

    const event = parseClerkWebhookEvent(JSON.parse(rawBody.toString('utf8')));
    if (event.type === 'user.updated' && event.data) {
      await this.syncUser(event.data);
    }
  }

  private async syncUser(clerkUser: ClerkUser) {
    const email = primaryEmail(clerkUser);
    if (!email || clerkUser.updated_at === undefined) {
      return;
    }

    const user = await this.findUser(clerkUser);
    if (!user) {
      return;
    }

    const name = fullName(clerkUser);
    const profile = { email, ...(name ? { name } : {}) };
    const fields = Object.entries(profile)
      .filter(([field, value]) => user[field as keyof typeof profile] !== value)
      .map(([field]) => field);

    let applied;
    try {
      applied = await this.user.applyClerkProfile(user.id, profile, new Date(clerkUser.updated_at));
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }
      this.logger.warn({ userId: user.id }, 'Clerk email already belongs to another user; not synced');
      return;
    }
    if (!applied) {
      this.logger.debug({ userId: user.id }, 'Stale Clerk profile ignored');
      return;
    }
    if (fields.length > 0) {
      this.logger.info({ userId: user.id, fields }, 'Synced user profile from Clerk');
    }
  }

  private async findUser({ id, external_id }: ClerkUser) {
    const user = id ? await this.user.getBySub(id) : undefined;
    return user ?? (external_id ? await this.user.getBySub(external_id) : undefined);
  }
}
