import { BadRequestException, ConflictException } from '@nestjs/common';
import { env } from 'src/env.js';
import { EmailService } from 'src/services/email.service.js';
import { Mocks, newMocks } from '../../test/mocks.js';

const audience = (overrides: object = {}) => ({
  allUsers: false,
  includeDisabled: false,
  userIds: [],
  emails: [],
  featureFlags: [],
  connectionTypes: [],
  allowlistPending: false,
  ...overrides,
});

const campaignRow = (overrides: object = {}) => ({
  id: 'campaign-1',
  stage: 'dispatched',
  category: 'transactional',
  subject: 'News for {{name|you}}',
  markdown: 'Hello **{{name|there}}**, this went to {{email}}.',
  preview: null,
  audience: audience(),
  createdBy: 'admin@futo.org',
  recipientCount: 2,
  createdAt: new Date('2026-12-01'),
  updatedAt: new Date('2026-12-01'),
  revision: 3,
  scheduledAt: null,
  startedAt: new Date('2026-12-01'),
  completedAt: null,
  leased: false,
  pendingCount: 2,
  sentCount: 0,
  failedCount: 0,
  suppressedCount: 0,
  ...overrides,
});

const inAnHour = () => new Date(Date.now() + 60 * 60 * 1000);

const campaignDto = (overrides: object = {}) => ({
  category: 'transactional' as const,
  subject: 'News',
  markdown: 'Hello',
  audience: audience({ emails: ['a@example.com', 'b@example.com'] }),
  expectedRecipientCount: 2,
  ...overrides,
});

describe(EmailService.name, () => {
  let mocks: Mocks;
  let sut: EmailService;

  beforeEach(() => {
    mocks = newMocks();
    sut = new EmailService(
      mocks.emailCampaign as never,
      mocks.emailAudience as never,
      mocks.emailSuppression as never,
      mocks.email as never,
      mocks.logger as never,
    );
  });

  describe('preview', () => {
    it('renders markdown into the email layout with sample variables', async () => {
      const { subject, html, text } = await sut.preview({
        category: 'transactional',
        subject: 'Hi {{name}}',
        markdown: '# Update\n\nYour address: {{email}} <script>alert(1)</script>',
      });

      expect(subject).toBe('Hi Ada Lovelace');
      expect(html).toContain('FUTO Backups');
      expect(html).toContain('Update</h1>');
      expect(html).toContain('ada@example.com');
      expect(html).not.toContain('<script>');
      expect(text).toContain('ada@example.com');
    });

    it('escapes variable values in the HTML body', async () => {
      const { html } = await sut.preview({
        category: 'transactional',
        subject: 's',
        markdown: '{{name}}',
        recipient: { name: '<b>Eve</b>', email: 'eve@example.com' },
      });

      expect(html).toContain('&lt;b&gt;Eve&lt;/b&gt;');
    });

    it('keeps literal text that looks like a personalisation slot', async () => {
      const literal = 'YVAR0YEND yv0t0x';
      for (const markdown of [literal, `${literal} {{name}}`]) {
        const { html, text } = await sut.preview({ category: 'transactional', subject: literal, markdown });
        expect(html).toContain(literal);
        expect(text).toContain(literal);
      }
    });

    it('URI-encodes values placed inside link URLs but not in visible text', async () => {
      const { html, text } = await sut.preview({
        category: 'transactional',
        subject: 's',
        markdown: '[Manage](https://example.com/u/{{name}}?n={{name}}) for {{name}}',
        recipient: { name: 'A&B #1?', email: 'a@example.com' },
      });

      expect(html).toContain('href="https://example.com/u/A%26B%20%231%3F?n=A%26B%20%231%3F"');
      expect(html).toContain('for A&amp;B #1?');
      expect(text).toContain('https://example.com/u/A%26B%20%231%3F?n=A%26B%20%231%3F');
    });
  });

  describe('resolveAudience', () => {
    it('merges segments, dedupes by lowercased email and prefers account matches', async () => {
      mocks.emailAudience.allUsers.mockResolvedValue([
        { email: 'Bob@Example.com', name: 'Bob', userId: 'user-bob' },
        { email: 'alice@example.com', name: 'Alice', userId: 'user-alice' },
      ]);
      mocks.emailAudience.usersByEmails.mockResolvedValue([
        { email: 'bob@example.com', name: 'Bob', userId: 'user-bob' },
      ]);

      const result = await sut.resolveAudience(
        audience({ allUsers: true, emails: ['BOB@example.com', 'carol@example.com'] }),
        'transactional',
      );

      expect(mocks.emailAudience.usersByEmails).toHaveBeenCalledWith(['bob@example.com', 'carol@example.com']);
      expect(result).toEqual({
        count: 3,
        suppressedCount: 0,
        withoutInviteCount: 3,
        sample: [
          { email: 'alice@example.com', name: 'Alice', userId: 'user-alice', inviteCode: null },
          { email: 'bob@example.com', name: 'Bob', userId: 'user-bob', inviteCode: null },
          { email: 'carol@example.com', name: '', userId: null, inviteCode: null },
        ],
      });
    });

    it('resolves feature flags against their registry default', async () => {
      await sut.resolveAudience(
        audience({ featureFlags: ['connection-restic'], includeDisabled: true }),
        'transactional',
      );

      expect(mocks.emailAudience.usersWithFlag).toHaveBeenCalledWith(
        'connection-restic',
        false,
        ['experimental'],
        true,
      );
    });

    it('leaves out suppressed addresses for the campaign category', async () => {
      mocks.emailSuppression.suppressedAmong.mockResolvedValue(new Set(['gone@example.com']));

      const result = await sut.resolveAudience(
        audience({ emails: ['gone@example.com', 'ok@example.com'] }),
        'marketing',
      );

      expect(mocks.emailSuppression.suppressedAmong).toHaveBeenCalledWith(
        ['gone@example.com', 'ok@example.com'],
        ['unsubscribed', 'complained', 'bounced'],
      );
      expect(result).toEqual(expect.objectContaining({ count: 1, suppressedCount: 1 }));
    });

    it('rejects unknown feature flags', async () => {
      await expect(sut.resolveAudience(audience({ featureFlags: ['nope'] }), 'transactional')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe('createCampaign', () => {
    it('refuses when the audience no longer matches the confirmed count', async () => {
      await expect(
        sut.createCampaign({ sub: 'admin' }, campaignDto({ expectedRecipientCount: 5 })),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(mocks.emailCampaign.create).not.toHaveBeenCalled();
    });

    it('refuses an empty audience', async () => {
      await expect(
        sut.createCampaign({ sub: 'admin' }, campaignDto({ audience: audience(), expectedRecipientCount: 1 })),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('stores the campaign with its recipients and the sender identity', async () => {
      mocks.emailCampaign.create.mockResolvedValue('campaign-1');
      mocks.emailCampaign.get.mockResolvedValue(campaignRow() as never);

      await sut.createCampaign({ sub: 'admin', email: 'admin@futo.org' }, campaignDto());

      expect(mocks.emailCampaign.create).toHaveBeenCalledWith(
        expect.objectContaining({ subject: 'News', createdBy: 'admin@futo.org', recipientCount: 2, preview: null }),
        [
          { email: 'a@example.com', name: '', userId: null, inviteCode: null },
          { email: 'b@example.com', name: '', userId: null, inviteCode: null },
        ],
      );
    });
  });

  describe('marketing', () => {
    it('adds the unsubscribe footer, postal address and one-click headers', async () => {
      const { html, text } = await sut.preview({ category: 'marketing', subject: 's', markdown: 'News' });
      expect(html).toContain('/api/email/unsubscribe?token=');
      expect(html).toContain('placeholder postal address');
      expect(text).toContain('Unsubscribe');

      await sut.sendTest({ category: 'marketing', subject: 's', markdown: 'News', to: 'Me@futo.org' });
      const [message] = mocks.email.send.mock.calls[0];
      expect(message.tag).toBe('broadcast-marketing');
      expect(message.headers).toEqual({
        'List-Unsubscribe': expect.stringMatching(/^<http.*\/api\/email\/unsubscribe\?token=.+>$/),
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      });
    });

    it('refuses to dispatch or retry marketing once the unsubscribe secret is gone', async () => {
      const secret = env.EMAIL_UNSUBSCRIBE_SECRET;
      env.EMAIL_UNSUBSCRIBE_SECRET = '';
      try {
        mocks.emailCampaign.get.mockResolvedValue(campaignRow({ category: 'marketing', failedCount: 1 }) as never);

        await sut.dispatch('campaign-1');
        await expect(sut.retryCampaign('campaign-1')).rejects.toThrow('EMAIL_UNSUBSCRIBE_SECRET');

        expect(mocks.email.sendBatch).not.toHaveBeenCalled();
        expect(mocks.emailCampaign.complete).not.toHaveBeenCalled();
        expect(mocks.logger.error).toHaveBeenCalled();
      } finally {
        env.EMAIL_UNSUBSCRIBE_SECRET = secret;
      }
    });

    it('keeps transactional email free of unsubscribe headers', async () => {
      await sut.sendTest({ category: 'transactional', subject: 's', markdown: 'Notice', to: 'me@futo.org' });
      const [message] = mocks.email.send.mock.calls[0];
      expect(message.headers).toBeUndefined();
      expect(message.htmlBody).not.toContain('unsubscribe');
    });

    it('suppresses every opt-out reason when forming marketing batches', async () => {
      mocks.emailCampaign.get.mockResolvedValue(campaignRow({ category: 'marketing' }) as never);

      await sut.dispatch('campaign-1');

      expect(mocks.emailCampaign.nextBatch).toHaveBeenCalledWith('campaign-1', 100, [
        'unsubscribed',
        'complained',
        'bounced',
      ]);
    });
  });

  describe('invites', () => {
    const inviteContent = { markdown: 'Code {{inviteCode}}\n\n[Join]({{inviteUrl}} "button")' };

    it('attaches unused allowlist invite codes to recipients', async () => {
      mocks.emailAudience.pendingInviteCodes.mockResolvedValue(new Map([['wait@example.com', 'WAIT123456']]));

      const result = await sut.resolveAudience(
        audience({ emails: ['wait@example.com', 'user@example.com'] }),
        'transactional',
      );

      expect(result.withoutInviteCount).toBe(1);
      expect(result.sample).toContainEqual(
        expect.objectContaining({ email: 'wait@example.com', inviteCode: 'WAIT123456' }),
      );
    });

    it('refuses an invite email when a recipient has no invite', async () => {
      mocks.emailAudience.pendingInviteCodes.mockResolvedValue(new Map([['a@example.com', 'CODEA00000']]));

      await expect(sut.createCampaign({ sub: 'admin' }, campaignDto({ ...inviteContent }))).rejects.toThrow(
        '1 recipient(s) have no unused allowlist invite',
      );
    });

    it('renders each invite button and marks delivered invites', async () => {
      mocks.emailCampaign.get.mockResolvedValue(campaignRow(inviteContent) as never);
      mocks.emailCampaign.nextBatch
        .mockResolvedValueOnce({
          key: 'batch-1',
          recipients: [{ id: 'r1', email: 'w@example.com', name: '', inviteCode: 'WAIT123456' }],
        })
        .mockResolvedValueOnce(null);
      mocks.email.sendBatch.mockResolvedValue([{ to: 'w@example.com', errorCode: 0, message: 'msg-1' }]);

      await sut.dispatch('campaign-1');

      const [[message]] = mocks.email.sendBatch.mock.calls[0];
      expect(message.htmlBody).toContain('/login/invite?code=WAIT123456');
      expect(message.htmlBody).toContain('Code WAIT123456');
      expect(mocks.emailCampaign.recordOutcomes).toHaveBeenCalledWith(
        [{ id: 'r1', providerMessageId: 'msg-1' }],
        [],
        ['WAIT123456'],
      );
    });

    it('shows a sample invite in previews', async () => {
      const { html } = await sut.preview({ category: 'transactional', subject: 's', ...inviteContent });
      expect(html).toContain('/login/invite?code=SAMPLE0000');
    });
  });

  describe('drafts and scheduling', () => {
    it('schedules instead of sending when a future time is given', async () => {
      mocks.emailCampaign.create.mockResolvedValue('campaign-1');
      mocks.emailCampaign.get.mockResolvedValue(campaignRow({ stage: 'scheduled' }) as never);
      const scheduledAt = inAnHour();

      const { campaign } = await sut.createCampaign({ sub: 'admin' }, campaignDto({ scheduledAt }));

      expect(mocks.emailCampaign.create).toHaveBeenCalledWith(
        expect.objectContaining({ stage: 'scheduled', scheduledAt, startedAt: null }),
        expect.any(Array),
      );
      expect(mocks.emailCampaign.claim).not.toHaveBeenCalled();
      expect(campaign.status).toBe('scheduled');
    });

    it('refuses a send time in the past', async () => {
      await expect(
        sut.createCampaign({ sub: 'admin' }, campaignDto({ scheduledAt: new Date(Date.now() - 1000) })),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('saves drafts without recipients and reports them as drafts', async () => {
      mocks.emailCampaign.create.mockResolvedValue('draft-1');
      mocks.emailCampaign.get.mockResolvedValue(campaignRow({ stage: 'draft', category: null }) as never);

      const { campaign } = await sut.saveDraft(
        { sub: 'admin' },
        { subject: '', markdown: 'wip', category: null, audience: audience() },
      );

      expect(mocks.emailCampaign.create).toHaveBeenCalledWith(
        expect.objectContaining({ stage: 'draft', recipientCount: 0 }),
        [],
      );
      expect(campaign.status).toBe('draft');
    });

    it('requires a category before a draft can be sent', async () => {
      mocks.emailCampaign.get.mockResolvedValue(campaignRow({ stage: 'draft', category: null }) as never);

      await expect(sut.sendDraft('campaign-1', { expectedRecipientCount: 1 })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('fixes the recipients of a draft when scheduling it', async () => {
      mocks.emailCampaign.get.mockResolvedValue(
        campaignRow({ stage: 'draft', audience: audience({ emails: ['a@example.com'] }) }) as never,
      );
      const scheduledAt = inAnHour();

      await sut.sendDraft('campaign-1', { expectedRecipientCount: 1, scheduledAt });

      expect(mocks.emailCampaign.finalizeDraft).toHaveBeenCalledWith(
        'campaign-1',
        [{ email: 'a@example.com', name: '', userId: null, inviteCode: null }],
        { stage: 'scheduled', scheduledAt, revision: 3 },
      );
      expect(mocks.emailCampaign.claim).not.toHaveBeenCalled();
    });

    it('dispatches due campaigns it can claim and releases the rest', async () => {
      mocks.emailCampaign.dueScheduled.mockResolvedValue(['due-1', 'due-2']);
      mocks.emailCampaign.markDispatched.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

      await sut.runDueCampaigns();

      expect(mocks.emailCampaign.markDispatched).toHaveBeenCalledTimes(2);
      expect(mocks.emailCampaign.release).toHaveBeenCalledWith('due-2', 'lease-1');
    });

    it('refuses to edit anything but a draft', async () => {
      mocks.emailCampaign.updateDraft.mockResolvedValue(false);
      mocks.emailCampaign.get.mockResolvedValue(campaignRow() as never);

      await expect(
        sut.saveDraft({ sub: 'admin' }, { subject: 's', markdown: 'm', category: null, audience: audience() }, 'c'),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('dispatch', () => {
    it('sends personalised batches under an idempotency key and records each outcome', async () => {
      mocks.emailCampaign.get.mockResolvedValue(campaignRow() as never);
      mocks.emailCampaign.nextBatch
        .mockResolvedValueOnce({
          key: 'batch-1',
          recipients: [
            { id: 'r1', email: 'alice@example.com', name: 'Alice', inviteCode: null },
            { id: 'r2', email: 'bad@example.com', name: '', inviteCode: null },
          ],
        })
        .mockResolvedValueOnce(null);
      mocks.email.sendBatch.mockResolvedValue([
        { to: 'alice@example.com', errorCode: 0, message: 'msg-1' },
        { to: 'bad@example.com', errorCode: 422, message: 'Invalid recipient' },
      ]);

      await sut.dispatch('campaign-1');

      const [messages, options] = mocks.email.sendBatch.mock.calls[0];
      expect(options).toEqual({ idempotencyKey: 'campaign-campaign-1/batch-1' });
      expect(messages[0]).toEqual(
        expect.objectContaining({ to: 'alice@example.com', subject: 'News for Alice', tag: 'broadcast-transactional' }),
      );
      expect(messages[0].htmlBody).toContain('Alice');
      expect(messages[1].subject).toBe('News for you');
      expect(messages[1].textBody).toContain('there');
      expect(mocks.emailCampaign.recordOutcomes).toHaveBeenCalledWith(
        [{ id: 'r1', providerMessageId: 'msg-1' }],
        [{ id: 'r2', error: '422: Invalid recipient', keepBatch: false }],
        [],
      );
      expect(mocks.emailCampaign.complete).toHaveBeenCalledWith('campaign-1');
      expect(mocks.emailCampaign.release).toHaveBeenCalledWith('campaign-1', 'lease-1');
    });

    it('keeps the batch key when the provider outcome is ambiguous', async () => {
      mocks.emailCampaign.get.mockResolvedValue(campaignRow() as never);
      mocks.emailCampaign.nextBatch
        .mockResolvedValueOnce({
          key: 'batch-1',
          recipients: [{ id: 'r1', email: 'a@example.com', name: '', inviteCode: null }],
        })
        .mockResolvedValueOnce(null);
      mocks.email.sendBatch.mockResolvedValue([{ to: 'a@example.com', errorCode: 1, message: 'socket hang up' }]);

      await sut.dispatch('campaign-1');

      expect(mocks.emailCampaign.recordOutcomes).toHaveBeenCalledWith(
        [],
        [{ id: 'r1', error: '1: socket hang up', keepBatch: true }],
        [],
      );
    });

    it('does nothing when another dispatcher holds the lease', async () => {
      mocks.emailCampaign.claim.mockResolvedValue(null);

      await sut.dispatch('campaign-1');

      expect(mocks.emailCampaign.nextBatch).not.toHaveBeenCalled();
      expect(mocks.emailCampaign.release).not.toHaveBeenCalled();
    });

    it('stops without completing when the lease is lost mid-send', async () => {
      mocks.emailCampaign.get.mockResolvedValue(campaignRow() as never);
      mocks.emailCampaign.renew.mockResolvedValue(false);

      await sut.dispatch('campaign-1');

      expect(mocks.email.sendBatch).not.toHaveBeenCalled();
      expect(mocks.emailCampaign.complete).not.toHaveBeenCalled();
    });

    it('releases the lease and leaves the campaign incomplete when sending throws', async () => {
      mocks.emailCampaign.get.mockResolvedValue(campaignRow() as never);
      mocks.emailCampaign.nextBatch.mockRejectedValue(new Error('db down'));

      await expect(sut.dispatch('campaign-1')).rejects.toThrow('db down');
      expect(mocks.emailCampaign.complete).not.toHaveBeenCalled();
      expect(mocks.emailCampaign.release).toHaveBeenCalled();

      const { campaign } = await sut.getCampaign('campaign-1');
      expect(campaign.status).toBe('interrupted');
    });
  });

  describe('retryCampaign', () => {
    it('claims the campaign before requeueing failed recipients', async () => {
      mocks.emailCampaign.get.mockResolvedValue(
        campaignRow({ completedAt: new Date(), pendingCount: 0, sentCount: 1, failedCount: 1 }) as never,
      );

      await sut.retryCampaign('campaign-1');

      expect(mocks.emailCampaign.claim).toHaveBeenCalledWith('campaign-1', 120);
      expect(mocks.emailCampaign.requeueFailed).toHaveBeenCalledWith('campaign-1');
    });

    it('refuses while another instance holds the lease', async () => {
      mocks.emailCampaign.get.mockResolvedValue(campaignRow({ failedCount: 1 }) as never);
      mocks.emailCampaign.claim.mockResolvedValue(null);

      await expect(sut.retryCampaign('campaign-1')).rejects.toBeInstanceOf(ConflictException);
      expect(mocks.emailCampaign.requeueFailed).not.toHaveBeenCalled();
    });

    it('refuses when nothing is left to send', async () => {
      mocks.emailCampaign.get.mockResolvedValue(
        campaignRow({ completedAt: new Date(), pendingCount: 0, sentCount: 2, failedCount: 0 }) as never,
      );

      await expect(sut.retryCampaign('campaign-1')).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
