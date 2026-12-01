import { BadRequestException, ConflictException } from '@nestjs/common';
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
  subject: 'News for {{name|you}}',
  markdown: 'Hello **{{name|there}}**, this went to {{email}}.',
  preview: null,
  audience: audience(),
  createdBy: 'admin@futo.org',
  recipientCount: 2,
  createdAt: new Date('2026-12-01'),
  completedAt: null,
  pendingCount: 2,
  sentCount: 0,
  failedCount: 0,
  ...overrides,
});

const campaignDto = (overrides: object = {}) => ({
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
      mocks.email as never,
      mocks.logger as never,
    );
  });

  describe('preview', () => {
    it('renders markdown into the email layout with sample variables', async () => {
      const { subject, html, text } = await sut.preview({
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
        subject: 's',
        markdown: '{{name}}',
        recipient: { name: '<b>Eve</b>', email: 'eve@example.com' },
      });

      expect(html).toContain('&lt;b&gt;Eve&lt;/b&gt;');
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
      );

      expect(mocks.emailAudience.usersByEmails).toHaveBeenCalledWith(['bob@example.com', 'carol@example.com']);
      expect(result).toEqual({
        count: 3,
        sample: [
          { email: 'alice@example.com', name: 'Alice', userId: 'user-alice' },
          { email: 'bob@example.com', name: 'Bob', userId: 'user-bob' },
          { email: 'carol@example.com', name: '', userId: null },
        ],
      });
    });

    it('resolves feature flags against their registry default', async () => {
      await sut.resolveAudience(audience({ featureFlags: ['connection-restic'], includeDisabled: true }));

      expect(mocks.emailAudience.usersWithFlag).toHaveBeenCalledWith('connection-restic', false, true);
    });

    it('rejects unknown feature flags', async () => {
      await expect(sut.resolveAudience(audience({ featureFlags: ['nope'] }))).rejects.toBeInstanceOf(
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
          { email: 'a@example.com', name: '', userId: null },
          { email: 'b@example.com', name: '', userId: null },
        ],
      );
    });
  });

  describe('dispatch', () => {
    it('sends personalised batches and records each outcome', async () => {
      mocks.emailCampaign.get.mockResolvedValue(campaignRow() as never);
      mocks.emailCampaign.nextPending
        .mockResolvedValueOnce([
          { id: 'r1', email: 'alice@example.com', name: 'Alice' },
          { id: 'r2', email: 'bad@example.com', name: '' },
        ])
        .mockResolvedValueOnce([]);
      mocks.email.sendBatch.mockResolvedValue([
        { to: 'alice@example.com', errorCode: 0, message: 'msg-1' },
        { to: 'bad@example.com', errorCode: 422, message: 'Invalid recipient' },
      ]);

      await sut.dispatch('campaign-1');

      const [messages] = mocks.email.sendBatch.mock.calls[0];
      expect(messages[0]).toEqual(
        expect.objectContaining({ to: 'alice@example.com', subject: 'News for Alice', tag: 'broadcast' }),
      );
      expect(messages[0].htmlBody).toContain('Alice');
      expect(messages[1].subject).toBe('News for you');
      expect(messages[1].textBody).toContain('there');
      expect(mocks.emailCampaign.markSent).toHaveBeenCalledWith([{ id: 'r1', providerMessageId: 'msg-1' }]);
      expect(mocks.emailCampaign.markFailed).toHaveBeenCalledWith([{ id: 'r2', error: '422: Invalid recipient' }]);
      expect(mocks.emailCampaign.complete).toHaveBeenCalledWith('campaign-1');
    });

    it('leaves the campaign incomplete when sending throws, so it reports as interrupted', async () => {
      mocks.emailCampaign.get.mockResolvedValue(campaignRow() as never);
      mocks.emailCampaign.nextPending.mockRejectedValue(new Error('db down'));

      await expect(sut.dispatch('campaign-1')).rejects.toThrow('db down');
      expect(mocks.emailCampaign.complete).not.toHaveBeenCalled();

      const { campaign } = await sut.getCampaign('campaign-1');
      expect(campaign.status).toBe('interrupted');
    });
  });

  describe('retryCampaign', () => {
    it('requeues failed recipients of a finished campaign', async () => {
      mocks.emailCampaign.get.mockResolvedValue(
        campaignRow({ completedAt: new Date(), pendingCount: 0, sentCount: 1, failedCount: 1 }) as never,
      );

      await sut.retryCampaign('campaign-1');

      expect(mocks.emailCampaign.requeueFailed).toHaveBeenCalledWith('campaign-1');
    });

    it('refuses when nothing is left to send', async () => {
      mocks.emailCampaign.get.mockResolvedValue(
        campaignRow({ completedAt: new Date(), pendingCount: 0, sentCount: 2, failedCount: 0 }) as never,
      );

      await expect(sut.retryCampaign('campaign-1')).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
