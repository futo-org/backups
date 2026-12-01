import { beforeEach, describe, expect, it, vi } from 'vitest';

const listUsers = vi.fn();
vi.mock('$lib/api/fetch-client', () => ({ listUsers }));

const { resolveUserId } = await import('./user');

const user = (id: string, email: string) => ({ id, email, name: '', sub: id, disabled: false, createdAt: '' });

describe('resolveUserId', () => {
  beforeEach(() => listUsers.mockReset());

  it('finds an exact email on a later page of substring matches', async () => {
    listUsers
      .mockResolvedValueOnce({
        items: [user('1', 'xa@example.com.evil'), user('2', 'b-a@example.com')],
        nextCursor: '2',
      })
      .mockResolvedValueOnce({ items: [user('3', 'A@example.com')], nextCursor: null });

    await expect(resolveUserId('a@example.com')).resolves.toBe('3');
    expect(listUsers).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: '2' }));
  });

  it('falls back to the only match when no email is exact', async () => {
    listUsers.mockResolvedValueOnce({ items: [user('1', 'alice@example.com')], nextCursor: null });

    await expect(resolveUserId('alice')).resolves.toBe('1');
  });

  it('refuses ambiguous searches across every page', async () => {
    listUsers
      .mockResolvedValueOnce({ items: [user('1', 'ann@example.com')], nextCursor: '1' })
      .mockResolvedValueOnce({ items: [user('2', 'anna@example.com')], nextCursor: null });

    await expect(resolveUserId('ann')).rejects.toThrow('Several users match');
  });
});
