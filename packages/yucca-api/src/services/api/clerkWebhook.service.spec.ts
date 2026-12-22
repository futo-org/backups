import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { apiEnv } from 'src/env.api.js';
import { ClerkWebhookService } from 'src/services/api/clerkWebhook.service.js';
import { Mocks, newMocks } from '../../../test/mocks.js';

const SECRET = `whsec_${Buffer.from('clerk-test-secret').toString('base64')}`;

const sign = (body: Buffer, id = 'msg_test', timestamp = String(Math.floor(Date.now() / 1000))) => {
  const key = Buffer.from(SECRET.replace(/^whsec_/, ''), 'base64');
  const signature = createHmac('sha256', key).update(`${id}.${timestamp}.`).update(body).digest('base64');
  return { id, timestamp, signature: `v1,${signature}` };
};

const userUpdated = (data: Record<string, unknown> = {}) => ({
  type: 'user.updated',
  data: {
    id: 'user_clerk',
    external_id: null,
    primary_email_address_id: 'idn_new',
    email_addresses: [
      { id: 'idn_old', email_address: 'old@example.com' },
      { id: 'idn_new', email_address: 'new@example.com' },
    ],
    first_name: null,
    last_name: null,
    updated_at: UPDATED_AT,
    ...data,
  },
});

const UPDATED_AT = 1_766_000_000_000;
const version = new Date(UPDATED_AT);

const existing = { id: 'user-id', disabled: false, name: 'Old Name', email: 'old@example.com' };

describe(ClerkWebhookService.name, () => {
  let sut: ClerkWebhookService;
  let mocks: Mocks;

  const deliver = (payload: object) => {
    const body = Buffer.from(JSON.stringify(payload));
    return sut.handleWebhook(sign(body), body);
  };

  beforeEach(() => {
    mocks = newMocks();
    sut = new ClerkWebhookService(mocks.user as never, mocks.logger as never);
    mocks.user.applyClerkProfile.mockResolvedValue({ id: 'user-id' });
    apiEnv.CLERK_WEBHOOK_SECRET = SECRET;
  });

  afterEach(() => {
    apiEnv.CLERK_WEBHOOK_SECRET = '';
  });

  it('is not found when no secret is configured', async () => {
    apiEnv.CLERK_WEBHOOK_SECRET = '';

    await expect(deliver(userUpdated())).rejects.toBeInstanceOf(NotFoundException);
    expect(mocks.user.getBySub).not.toHaveBeenCalled();
  });

  it('rejects a bad signature', async () => {
    const body = Buffer.from(JSON.stringify(userUpdated()));
    const tampered = Buffer.from(JSON.stringify(userUpdated({ id: 'user_other' })));

    await expect(sut.handleWebhook(sign(tampered), body)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(sut.handleWebhook({}, body)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(mocks.user.getBySub).not.toHaveBeenCalled();
  });

  it('updates the email to the primary address', async () => {
    mocks.user.getBySub.mockResolvedValue(existing);

    await deliver(userUpdated());

    expect(mocks.user.getBySub).toHaveBeenCalledWith('user_clerk');
    expect(mocks.user.applyClerkProfile).toHaveBeenCalledWith('user-id', { email: 'new@example.com' }, version);
    expect(mocks.logger.info).toHaveBeenCalledWith(
      { userId: 'user-id', fields: ['email'] },
      'Synced user profile from Clerk',
    );
  });

  it('skips an email that already belongs to another user', async () => {
    mocks.user.getBySub.mockResolvedValue(existing);
    mocks.user.applyClerkProfile.mockRejectedValue(Object.assign(new Error('duplicate key'), { code: '23505' }));

    await expect(deliver(userUpdated())).resolves.toBeUndefined();
    expect(mocks.logger.warn).toHaveBeenCalledWith(
      { userId: 'user-id' },
      'Clerk email already belongs to another user; not synced',
    );
  });

  it('rethrows other update failures', async () => {
    mocks.user.getBySub.mockResolvedValue(existing);
    mocks.user.applyClerkProfile.mockRejectedValue(new Error('boom'));

    await expect(deliver(userUpdated())).rejects.toThrow('boom');
  });

  it('does not report a change to a non-primary address', async () => {
    mocks.user.getBySub.mockResolvedValue(existing);

    await deliver(
      userUpdated({
        primary_email_address_id: 'idn_old',
        email_addresses: [
          { id: 'idn_old', email_address: 'old@example.com' },
          { id: 'idn_new', email_address: 'added@example.com' },
        ],
      }),
    );

    expect(mocks.user.applyClerkProfile).toHaveBeenCalledWith('user-id', { email: 'old@example.com' }, version);
    expect(mocks.logger.info).not.toHaveBeenCalled();
  });

  it('does nothing without a primary address', async () => {
    await deliver(userUpdated({ primary_email_address_id: null }));

    expect(mocks.user.getBySub).not.toHaveBeenCalled();
    expect(mocks.user.applyClerkProfile).not.toHaveBeenCalled();
  });

  it('updates the name from first and last name when present', async () => {
    mocks.user.getBySub.mockResolvedValue(existing);

    await deliver(userUpdated({ first_name: ' Ada ', last_name: 'Lovelace' }));

    expect(mocks.user.applyClerkProfile).toHaveBeenCalledWith(
      'user-id',
      { email: 'new@example.com', name: 'Ada Lovelace' },
      version,
    );
  });

  it('leaves the name alone when Clerk has none', async () => {
    mocks.user.getBySub.mockResolvedValue({ ...existing, email: 'new@example.com' });

    await deliver(userUpdated({ first_name: '  ', last_name: null }));

    expect(mocks.user.applyClerkProfile).toHaveBeenCalledWith('user-id', { email: 'new@example.com' }, version);
    expect(mocks.logger.info).not.toHaveBeenCalled();
  });

  it('ignores a snapshot without updated_at', async () => {
    mocks.user.getBySub.mockResolvedValue(existing);

    await deliver(userUpdated({ updated_at: undefined }));

    expect(mocks.user.applyClerkProfile).not.toHaveBeenCalled();
  });

  it('ignores a snapshot no newer than the last one applied', async () => {
    mocks.user.getBySub.mockResolvedValue(existing);
    mocks.user.applyClerkProfile.mockResolvedValue(undefined);

    await expect(deliver(userUpdated())).resolves.toBeUndefined();
    expect(mocks.logger.debug).toHaveBeenCalledWith({ userId: 'user-id' }, 'Stale Clerk profile ignored');
    expect(mocks.logger.info).not.toHaveBeenCalled();
  });

  it('does nothing for an unknown user', async () => {
    mocks.user.getBySub.mockResolvedValue(undefined);

    await deliver(userUpdated({ external_id: 'zitadel-sub' }));

    expect(mocks.user.getBySub).toHaveBeenCalledWith('user_clerk');
    expect(mocks.user.getBySub).toHaveBeenCalledWith('zitadel-sub');
    expect(mocks.user.applyClerkProfile).not.toHaveBeenCalled();
  });

  it('falls back to the external id for users whose sub was not remapped', async () => {
    mocks.user.getBySub.mockImplementation((sub) => Promise.resolve(sub === 'zitadel-sub' ? existing : undefined));

    await deliver(userUpdated({ external_id: 'zitadel-sub' }));

    expect(mocks.user.applyClerkProfile).toHaveBeenCalledWith('user-id', { email: 'new@example.com' }, version);
  });

  it('ignores other event types', async () => {
    await deliver({ ...userUpdated(), type: 'user.created' });
    await deliver({ type: 'session.created', data: { id: 'sess_1' } });

    expect(mocks.user.getBySub).not.toHaveBeenCalled();
    expect(mocks.user.applyClerkProfile).not.toHaveBeenCalled();
  });
});
