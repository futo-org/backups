import {
  compileMarkdownEmail,
  type EmailVariables,
  type MarkdownEmailInput,
  type MarkdownEmailTemplate,
  usesInviteVariables,
} from '@common/emails';
import { featureFlagByKey } from '@common/server';
import { EmailMessage, EmailRepository, signUnsubscribeToken } from '@common/server/email';
import { LoggerRepository } from '@common/server/otel';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  NotImplementedException,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { AuthDto } from 'src/dto/admin/auth.dto.js';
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
  EmailCampaignSendRequestDto,
  EmailCategory,
  EmailDraftRequestDto,
  EmailPreviewRequestDto,
  EmailPreviewResponseDto,
  EmailSuppressionCreateRequestDto,
  EmailSuppressionListQueryDto,
  EmailSuppressionListResponseDto,
  EmailSuppressionResponseDto,
  EmailTestRequestDto,
} from 'src/dto/admin/email.dto.js';
import { adminEnv } from 'src/env.admin.js';
import { AudienceMember, EmailAudienceRepository, Recipient } from 'src/repositories/emailAudience.repository.js';
import { EmailCampaignRepository } from 'src/repositories/emailCampaign.repository.js';
import { EmailSuppressionRepository } from 'src/repositories/emailSuppression.repository.js';
import { EmailCampaignAudience } from 'src/schema/tables/emailCampaign.table.js';
import { EmailSuppressionReason } from 'src/schema/tables/emailSuppression.table.js';
import { resolveLimit } from 'src/utils/pagination.js';

const SEND_BATCH_SIZE = 100;
const AUDIENCE_SAMPLE_SIZE = 100;
const SAMPLE_INVITE_CODE = 'SAMPLE0000';
const PREVIEW_RECIPIENT = { name: 'Ada Lovelace', email: 'ada@example.com', inviteCode: SAMPLE_INVITE_CODE };

interface Addressee {
  email: string;
  name: string;
  inviteCode: string | null;
}
const LEASE_SECONDS = 120;
const SCHEDULER_BATCH = 10;
const MAX_SCHEDULE_AHEAD_MS = 366 * 24 * 60 * 60 * 1000;

// Anything else (network errors, 5xx, 409 idempotency conflicts, unparseable replies) may have been
// accepted by Resend, so the batch keeps its idempotency key and a retry cannot deliver it twice.
const isDefinitiveRejection = (errorCode: number) =>
  errorCode >= 400 && errorCode < 500 && errorCode !== 409 && errorCode !== 429;

const inviteUrl = (code: string) => {
  const url = new URL('/login/invite', adminEnv.WEB_BASE_URL);
  url.searchParams.set('code', code);
  return url.href;
};

const validScheduledAt = (scheduledAt?: Date): Date | null => {
  if (!scheduledAt) {
    return null;
  }
  const ahead = scheduledAt.getTime() - Date.now();
  if (ahead <= 0) {
    throw new BadRequestException('Pick a send time in the future');
  }
  if (ahead > MAX_SCHEDULE_AHEAD_MS) {
    throw new BadRequestException('Campaigns can be scheduled at most a year ahead');
  }
  return scheduledAt;
};

type CampaignRow = NonNullable<Awaited<ReturnType<EmailCampaignRepository['get']>>>;

interface EmailContent {
  subject: string;
  markdown: string;
  preview?: string | null;
  category: EmailCategory;
}

const SUPPRESSED_FOR: Record<EmailCategory, EmailSuppressionReason[]> = {
  marketing: ['unsubscribed', 'complained', 'bounced'],
  transactional: ['bounced'],
};

@Injectable()
export class EmailService implements OnApplicationBootstrap, OnApplicationShutdown {
  private scheduler?: NodeJS.Timeout;

  constructor(
    private readonly campaigns: EmailCampaignRepository,
    private readonly audience: EmailAudienceRepository,
    private readonly suppressions: EmailSuppressionRepository,
    private readonly email: EmailRepository,
    private readonly logger: LoggerRepository,
  ) {}

  async preview({ recipient, ...content }: EmailPreviewRequestDto): Promise<EmailPreviewResponseDto> {
    const render = await this.compile(content);
    const addressee = recipient ? { ...recipient, inviteCode: SAMPLE_INVITE_CODE } : PREVIEW_RECIPIENT;
    const { subject, htmlBody, textBody } = render(this.variables(content.category, addressee));
    return { subject, html: htmlBody, text: textBody };
  }

  async sendTest({ to, name, ...content }: EmailTestRequestDto): Promise<void> {
    this.requireUnsubscribeSecret(content.category);
    const render = await this.compile(content);
    await this.email.send(
      this.message(content.category, render, { email: to, name: name ?? '', inviteCode: SAMPLE_INVITE_CODE }),
    );
  }

  async resolveAudience(audience: EmailAudience, category: EmailCategory): Promise<EmailAudienceResponseDto> {
    const { recipients, suppressedCount } = await this.resolveRecipients(audience, category);
    return {
      count: recipients.length,
      suppressedCount,
      withoutInviteCount: recipients.filter((recipient) => !recipient.inviteCode).length,
      sample: recipients.slice(0, AUDIENCE_SAMPLE_SIZE),
    };
  }

  async createCampaign(auth: AuthDto, dto: EmailCampaignCreateRequestDto): Promise<EmailCampaignResponseDto> {
    this.requireUnsubscribeSecret(dto.category);
    const scheduledAt = validScheduledAt(dto.scheduledAt);
    const recipients = await this.confirmedRecipients(dto, dto.audience, dto.category, dto.expectedRecipientCount);

    const id = await this.campaigns.create(
      {
        stage: scheduledAt ? 'scheduled' : 'dispatched',
        scheduledAt,
        startedAt: scheduledAt ? null : new Date(),
        category: dto.category,
        subject: dto.subject,
        markdown: dto.markdown,
        preview: dto.preview || null,
        audience: dto.audience,
        createdBy: auth.email ?? auth.sub,
        recipientCount: recipients.length,
      },
      recipients,
    );

    if (!scheduledAt) {
      await this.startNow(id);
    }
    return { campaign: await this.getCampaignDto(id) };
  }

  async saveDraft(auth: AuthDto, dto: EmailDraftRequestDto, id?: string): Promise<EmailCampaignResponseDto> {
    const content = {
      subject: dto.subject,
      markdown: dto.markdown,
      preview: dto.preview || null,
      category: dto.category,
      audience: dto.audience,
    };
    if (id === undefined) {
      const created = await this.campaigns.create(
        { ...content, stage: 'draft', createdBy: auth.email ?? auth.sub, recipientCount: 0 },
        [],
      );
      return { campaign: await this.getCampaignDto(created) };
    }
    if (!(await this.campaigns.updateDraft(id, content))) {
      await this.getCampaignDto(id);
      throw new ConflictException('Only drafts can be edited');
    }
    return { campaign: await this.getCampaignDto(id) };
  }

  async sendDraft(id: string, dto: EmailCampaignSendRequestDto): Promise<EmailCampaignResponseDto> {
    const row = await this.campaigns.get(id);
    if (!row) {
      throw new NotFoundException(`Email campaign ${id} not found`);
    }
    const draft = this.toDto(row);
    if (draft.status !== 'draft') {
      throw new ConflictException('Only drafts can be sent');
    }
    const { category } = draft;
    if (!category) {
      throw new BadRequestException('Choose whether this email is transactional or marketing');
    }
    if (!draft.subject.trim() || !draft.markdown.trim()) {
      throw new BadRequestException('Add a subject and a message before sending');
    }
    this.requireUnsubscribeSecret(category);
    const scheduledAt = validScheduledAt(dto.scheduledAt);
    const recipients = await this.confirmedRecipients(
      { subject: draft.subject, markdown: draft.markdown, ...(draft.preview ? { preview: draft.preview } : {}) },
      draft.audience,
      category,
      dto.expectedRecipientCount,
    );

    const stage = scheduledAt ? 'scheduled' : 'dispatched';
    if (!(await this.campaigns.finalizeDraft(id, recipients, { stage, scheduledAt, revision: row.revision }))) {
      throw new ConflictException('The draft changed while it was being sent');
    }
    if (!scheduledAt) {
      await this.startNow(id);
    }
    return { campaign: await this.getCampaignDto(id) };
  }

  async unscheduleCampaign(id: string): Promise<EmailCampaignResponseDto> {
    if (!(await this.campaigns.unschedule(id))) {
      await this.getCampaignDto(id);
      throw new ConflictException('Only scheduled campaigns that have not started sending can be unscheduled');
    }
    return { campaign: await this.getCampaignDto(id) };
  }

  async deleteCampaign(id: string): Promise<void> {
    if (!(await this.campaigns.deleteUnsent(id))) {
      await this.getCampaignDto(id);
      throw new ConflictException('Only drafts and scheduled campaigns that have not started can be deleted');
    }
  }

  async runDueCampaigns(): Promise<void> {
    for (const id of await this.campaigns.dueScheduled(SCHEDULER_BATCH)) {
      const lease = await this.campaigns.claim(id, LEASE_SECONDS);
      if (!lease) {
        continue;
      }
      if (await this.campaigns.markDispatched(id)) {
        this.runInBackground(id, lease);
      } else {
        await this.campaigns.release(id, lease);
      }
    }
  }

  onApplicationBootstrap() {
    if (adminEnv.EMAIL_SCHEDULER_INTERVAL_MS > 0) {
      this.scheduler = setInterval(() => {
        this.runDueCampaigns().catch((error: unknown) => this.logger.error(error, 'Email scheduler tick failed'));
      }, adminEnv.EMAIL_SCHEDULER_INTERVAL_MS);
      this.scheduler.unref();
    }
  }

  onApplicationShutdown() {
    clearInterval(this.scheduler);
  }

  async listCampaigns(query: EmailCampaignListQueryDto): Promise<EmailCampaignListResponseDto> {
    const page = await this.campaigns.list({
      cursor: query.cursor,
      limit: resolveLimit(query.limit),
      stage: query.stage,
    });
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
    if (campaign.status === 'draft' || campaign.status === 'scheduled') {
      throw new ConflictException('Only campaigns that have started sending can be retried');
    }
    if (campaign.pendingCount === 0 && campaign.failedCount === 0) {
      throw new ConflictException('Every recipient already received the campaign');
    }
    if (campaign.category) {
      this.requireUnsubscribeSecret(campaign.category);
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

  listSuppressions(query: EmailSuppressionListQueryDto): Promise<EmailSuppressionListResponseDto> {
    return this.suppressions.list({ cursor: query.cursor, limit: resolveLimit(query.limit), q: query.q || undefined });
  }

  async addSuppression(auth: AuthDto, dto: EmailSuppressionCreateRequestDto): Promise<EmailSuppressionResponseDto> {
    const suppression = await this.suppressions.add(
      dto.email,
      dto.reason,
      `admin:${auth.email ?? auth.sub}`,
      dto.detail ?? null,
    );
    return { suppression };
  }

  async removeSuppression(id: string): Promise<void> {
    if (!(await this.suppressions.delete(id))) {
      throw new NotFoundException(`Email suppression ${id} not found`);
    }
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

  private async startNow(id: string) {
    const lease = await this.campaigns.claim(id, LEASE_SECONDS);
    if (lease) {
      this.runInBackground(id, lease);
    }
  }

  private async confirmedRecipients(
    content: MarkdownEmailInput,
    audience: EmailCampaignAudience,
    category: EmailCategory,
    expected: number,
  ) {
    const { recipients } = await this.resolveRecipients(audience, category);
    if (recipients.length === 0) {
      throw new BadRequestException('The audience has no recipients');
    }
    const withoutInvite = recipients.filter((recipient) => !recipient.inviteCode).length;
    if (usesInviteVariables(content) && withoutInvite > 0) {
      throw new BadRequestException(
        `${withoutInvite} recipient(s) have no unused allowlist invite, so their invite code or button would be empty`,
      );
    }
    if (recipients.length !== expected) {
      throw new ConflictException(
        `The audience now resolves to ${recipients.length} recipients, not the ${expected} confirmed`,
      );
    }
    return recipients;
  }

  private async sendPending(id: string, lease: string) {
    const campaign = await this.campaigns.get(id);
    const category = campaign?.category;
    if (!campaign || campaign.stage !== 'dispatched' || !category) {
      return;
    }
    if (category === 'marketing' && !adminEnv.EMAIL_UNSUBSCRIBE_SECRET) {
      this.logger.error(
        { campaignId: id },
        'EMAIL_UNSUBSCRIBE_SECRET is unset; not sending a marketing campaign without unsubscribe links',
      );
      return;
    }
    const render = await this.compile({ ...campaign, category });
    const deliversInvites = usesInviteVariables({ ...campaign, preview: campaign.preview ?? undefined });

    for (;;) {
      if (!(await this.campaigns.renew(id, lease, LEASE_SECONDS))) {
        this.logger.warn({ campaignId: id }, 'Lost the email campaign lease; another dispatcher took over');
        return;
      }
      const batch = await this.campaigns.nextBatch(id, SEND_BATCH_SIZE, SUPPRESSED_FOR[category]);
      if (!batch) {
        break;
      }

      const { recipients } = batch;
      const results = await this.email.sendBatch(
        recipients.map((recipient) => this.message(category, render, recipient)),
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
      const sentIds = new Set(sent.map((outcome) => outcome.id));
      const deliveredInviteCodes = deliversInvites
        ? recipients.flatMap((recipient) =>
            sentIds.has(recipient.id) && recipient.inviteCode ? [recipient.inviteCode] : [],
          )
        : [];
      await this.campaigns.recordOutcomes(sent, failed, deliveredInviteCodes);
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
    if (row.stage === 'draft') {
      return 'draft';
    }
    if (row.leased) {
      return 'sending';
    }
    if (row.stage === 'scheduled') {
      return 'scheduled';
    }
    if (row.completedAt === null) {
      return 'interrupted';
    }
    return row.failedCount > 0 ? 'partial' : 'sent';
  }

  private compile({ subject, markdown, preview, category }: EmailContent): Promise<MarkdownEmailTemplate> {
    return compileMarkdownEmail({
      subject,
      markdown,
      ...(preview ? { preview } : {}),
      ...(category === 'marketing' ? { marketing: { postalAddress: adminEnv.EMAIL_POSTAL_ADDRESS || undefined } } : {}),
    });
  }

  private requireUnsubscribeSecret(category: EmailCategory) {
    if (category === 'marketing' && !adminEnv.EMAIL_UNSUBSCRIBE_SECRET) {
      throw new NotImplementedException('Marketing email needs EMAIL_UNSUBSCRIBE_SECRET to sign unsubscribe links');
    }
  }

  private unsubscribeUrl(email: string) {
    const url = new URL('/api/email/unsubscribe', adminEnv.WEB_BASE_URL);
    url.searchParams.set('token', signUnsubscribeToken(email, adminEnv.EMAIL_UNSUBSCRIBE_SECRET));
    return url.href;
  }

  private variables(category: EmailCategory, { email, name, inviteCode }: Addressee): EmailVariables {
    return {
      email,
      name,
      ...(inviteCode ? { inviteCode, inviteUrl: inviteUrl(inviteCode) } : {}),
      ...(category === 'marketing' && adminEnv.EMAIL_UNSUBSCRIBE_SECRET
        ? { unsubscribeUrl: this.unsubscribeUrl(email) }
        : {}),
    };
  }

  private message(category: EmailCategory, render: MarkdownEmailTemplate, addressee: Addressee): EmailMessage {
    const variables = this.variables(category, addressee);
    return {
      to: addressee.email,
      tag: `broadcast-${category}`,
      ...render(variables),
      ...(variables.unsubscribeUrl
        ? {
            headers: {
              'List-Unsubscribe': `<${variables.unsubscribeUrl}>`,
              'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
            },
          }
        : {}),
    };
  }

  private async resolveRecipients(
    audience: EmailCampaignAudience,
    category: EmailCategory,
  ): Promise<{ recipients: Recipient[]; suppressedCount: number }> {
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

    const [suppressed, inviteCodes] = await Promise.all([
      this.suppressions.suppressedAmong([...recipients.keys()], SUPPRESSED_FOR[category]),
      this.audience.pendingInviteCodes([...recipients.keys()]),
    ]);
    return {
      recipients: [...recipients.values()]
        .filter((recipient) => !suppressed.has(recipient.email))
        .map((recipient) => ({ ...recipient, inviteCode: inviteCodes.get(recipient.email) ?? null }))
        .toSorted((a, b) => a.email.localeCompare(b.email)),
      suppressedCount: suppressed.size,
    };
  }
}
