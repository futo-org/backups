import { compileMarkdownEmail, type MarkdownEmailInput } from '@common/emails';
import { featureFlagByKey } from '@common/server';
import { EmailRepository } from '@common/server/email';
import { LoggerRepository } from '@common/server/otel';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuthDto } from 'src/dto/auth.dto.js';
import {
  EmailAudience,
  EmailAudienceResponseDto,
  EmailCampaignCreateRequestDto,
  EmailCampaignDto,
  EmailCampaignListQueryDto,
  EmailCampaignListResponseDto,
  EmailCampaignRecipientListQueryDto,
  EmailCampaignRecipientListResponseDto,
  EmailCampaignResponseDto,
  EmailPreviewRequestDto,
  EmailPreviewResponseDto,
  EmailTestRequestDto,
} from 'src/dto/email.dto.js';
import { AudienceMember, EmailAudienceRepository } from 'src/repositories/emailAudience.repository.js';
import { EmailCampaignRepository } from 'src/repositories/emailCampaign.repository.js';
import { resolveLimit } from 'src/utils/pagination.js';

const SEND_BATCH_SIZE = 100;
const AUDIENCE_SAMPLE_SIZE = 100;
const PREVIEW_RECIPIENT = { name: 'Ada Lovelace', email: 'ada@example.com' };
const BROADCAST_TAG = 'broadcast';
const LEASE_SECONDS = 120;

// Anything else (network errors, 5xx, 409 idempotency conflicts, unparseable replies) may have been
// accepted by Resend, so the batch keeps its idempotency key and a retry cannot deliver it twice.
const isDefinitiveRejection = (errorCode: number) =>
  errorCode >= 400 && errorCode < 500 && errorCode !== 409 && errorCode !== 429;

type CampaignRow = NonNullable<Awaited<ReturnType<EmailCampaignRepository['get']>>>;

@Injectable()
export class EmailService {
  constructor(
    private readonly campaigns: EmailCampaignRepository,
    private readonly audience: EmailAudienceRepository,
    private readonly email: EmailRepository,
    private readonly logger: LoggerRepository,
  ) {}

  async preview({ recipient, ...content }: EmailPreviewRequestDto): Promise<EmailPreviewResponseDto> {
    const render = await compileMarkdownEmail(toEmailInput(content));
    const { subject, htmlBody, textBody } = render(recipient ?? PREVIEW_RECIPIENT);
    return { subject, html: htmlBody, text: textBody };
  }

  async sendTest({ to, name, ...content }: EmailTestRequestDto): Promise<void> {
    const render = await compileMarkdownEmail(toEmailInput(content));
    await this.email.send({ to, tag: BROADCAST_TAG, ...render({ name: name ?? '', email: to }) });
  }

  async resolveAudience(audience: EmailAudience): Promise<EmailAudienceResponseDto> {
    const recipients = await this.resolveRecipients(audience);
    return { count: recipients.length, sample: recipients.slice(0, AUDIENCE_SAMPLE_SIZE) };
  }

  async createCampaign(auth: AuthDto, dto: EmailCampaignCreateRequestDto): Promise<EmailCampaignResponseDto> {
    const recipients = await this.resolveRecipients(dto.audience);
    if (recipients.length === 0) {
      throw new BadRequestException('The audience has no recipients');
    }
    if (recipients.length !== dto.expectedRecipientCount) {
      throw new ConflictException(
        `The audience now resolves to ${recipients.length} recipients, not the ${dto.expectedRecipientCount} confirmed`,
      );
    }

    const id = await this.campaigns.create(
      {
        subject: dto.subject,
        markdown: dto.markdown,
        preview: dto.preview || null,
        audience: dto.audience,
        createdBy: auth.email ?? auth.sub,
        recipientCount: recipients.length,
      },
      recipients,
    );

    const lease = await this.campaigns.claim(id, LEASE_SECONDS);
    if (lease) {
      this.runInBackground(id, lease);
    }
    return { campaign: await this.getCampaignDto(id) };
  }

  async listCampaigns(query: EmailCampaignListQueryDto): Promise<EmailCampaignListResponseDto> {
    const page = await this.campaigns.list({ cursor: query.cursor, limit: resolveLimit(query.limit) });
    return { items: page.items.map((row) => this.toDto(row)), nextCursor: page.nextCursor };
  }

  async getCampaign(id: string): Promise<EmailCampaignResponseDto> {
    return { campaign: await this.getCampaignDto(id) };
  }

  async listRecipients(
    id: string,
    query: EmailCampaignRecipientListQueryDto,
  ): Promise<EmailCampaignRecipientListResponseDto> {
    await this.getCampaignDto(id);
    return this.campaigns.listRecipients(id, {
      cursor: query.cursor,
      limit: resolveLimit(query.limit),
      status: query.status,
    });
  }

  async retryCampaign(id: string): Promise<EmailCampaignResponseDto> {
    const campaign = await this.getCampaignDto(id);
    if (campaign.pendingCount === 0 && campaign.failedCount === 0) {
      throw new ConflictException('Every recipient already received the campaign');
    }
    const lease = campaign.status === 'sending' ? null : await this.campaigns.claim(id, LEASE_SECONDS);
    if (!lease) {
      throw new ConflictException('The campaign is still sending');
    }

    try {
      await this.campaigns.requeueFailed(id);
    } catch (error) {
      await this.campaigns.release(id, lease);
      throw error;
    }
    this.runInBackground(id, lease);
    return { campaign: await this.getCampaignDto(id) };
  }

  async dispatch(id: string): Promise<void> {
    const lease = await this.campaigns.claim(id, LEASE_SECONDS);
    if (lease) {
      await this.run(id, lease);
    }
  }

  private async run(id: string, lease: string) {
    try {
      await this.sendPending(id, lease);
    } finally {
      await this.campaigns.release(id, lease);
    }
  }

  private async sendPending(id: string, lease: string) {
    const campaign = await this.campaigns.get(id);
    if (!campaign) {
      return;
    }
    const render = await compileMarkdownEmail(toEmailInput(campaign));

    for (;;) {
      if (!(await this.campaigns.renew(id, lease, LEASE_SECONDS))) {
        this.logger.warn({ campaignId: id }, 'Lost the email campaign lease; another dispatcher took over');
        return;
      }
      const batch = await this.campaigns.nextBatch(id, SEND_BATCH_SIZE);
      if (!batch) {
        break;
      }

      const { recipients } = batch;
      const results = await this.email.sendBatch(
        recipients.map((recipient) => ({ to: recipient.email, tag: BROADCAST_TAG, ...render(recipient) })),
        { idempotencyKey: `campaign-${id}/${batch.key}` },
      );

      const sent = results.flatMap((result, i) =>
        result.errorCode === 0 ? [{ id: recipients[i]!.id, providerMessageId: result.message }] : [],
      );
      const failed = results.flatMap((result, i) =>
        result.errorCode === 0
          ? []
          : [
              {
                id: recipients[i]!.id,
                error: `${result.errorCode}: ${result.message}`,
                keepBatch: !isDefinitiveRejection(result.errorCode),
              },
            ],
      );
      await this.campaigns.recordOutcomes(sent, failed);
    }

    await this.campaigns.complete(id);
  }

  private runInBackground(id: string, lease: string) {
    this.run(id, lease).catch((error: unknown) => this.logger.error(error, `Email campaign ${id} stopped sending`));
  }

  private async getCampaignDto(id: string): Promise<EmailCampaignDto> {
    const row = await this.campaigns.get(id);
    if (!row) {
      throw new NotFoundException(`Email campaign ${id} not found`);
    }
    return this.toDto(row);
  }

  private toDto(row: CampaignRow): EmailCampaignDto {
    return { ...row, status: this.statusOf(row) };
  }

  private statusOf(row: CampaignRow): EmailCampaignDto['status'] {
    if (row.leased) {
      return 'sending';
    }
    if (row.completedAt === null) {
      return 'interrupted';
    }
    return row.failedCount > 0 ? 'partial' : 'sent';
  }

  private async resolveRecipients(audience: EmailAudience): Promise<AudienceMember[]> {
    const flags = audience.featureFlags.map((key) => {
      const flag = featureFlagByKey(key);
      if (!flag) {
        throw new BadRequestException(`Unknown feature flag: ${key}`);
      }
      return flag;
    });
    const emails = [...new Set(audience.emails.map((email) => email.toLowerCase()))];

    const none = Promise.resolve([]);
    const groups = await Promise.all([
      audience.allUsers ? this.audience.allUsers(audience.includeDisabled) : none,
      this.audience.usersByIds(audience.userIds),
      this.audience.usersByEmails(emails),
      ...flags.map((flag) => this.audience.usersWithFlag(flag.key, flag.default, audience.includeDisabled)),
      audience.connectionTypes.length > 0
        ? this.audience.usersWithConnectionTypes(audience.connectionTypes, audience.includeDisabled)
        : none,
      audience.allowlistPending ? this.audience.allowlistPending() : none,
    ]);
    const unmatched = emails.map((email) => ({ email, name: '', userId: null }));

    const recipients = new Map<string, AudienceMember>();
    for (const member of [...groups.flat(), ...unmatched]) {
      const email = member.email.toLowerCase();
      const existing = recipients.get(email);
      if (!existing || (!existing.userId && member.userId)) {
        recipients.set(email, { ...member, email });
      }
    }

    return [...recipients.values()].toSorted((a, b) => a.email.localeCompare(b.email));
  }
}

const toEmailInput = ({ subject, markdown, preview }: MarkdownEmailInput | CampaignRow): MarkdownEmailInput => ({
  subject,
  markdown,
  ...(preview ? { preview } : {}),
});
