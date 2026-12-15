import { NotFoundException } from '@nestjs/common';
import { UserService } from 'src/services/admin/user.service.js';
import { Mocks, newMocks } from '../../../test/mocks.js';

describe(UserService.name, () => {
  let sut: UserService;
  let mocks: Mocks;

  const user = { id: 'user-1', sub: 'sub-1', name: 'Someone', email: 'someone@example.test', disabled: false };
  const link = {
    id: 'link-1',
    userId: 'user-1',
    discordUserId: '123456789',
    discordUsername: 'someone',
    createdAt: new Date('2026-08-26T00:00:00.000Z'),
  };

  beforeEach(() => {
    mocks = newMocks();
    sut = new UserService(
      mocks.user as never,
      mocks.session as never,
      mocks.discordLink as never,
      mocks.billingAccount as never,
    );
  });

  describe('getFamily', () => {
    it('returns null for a user without a billing account yet', async () => {
      mocks.billingAccount.getMembership.mockResolvedValue(void 0);

      await expect(sut.getFamily('user-1')).resolves.toEqual({ family: null, rejoinAvailableAt: null });
    });

    it('marks the owner among the members', async () => {
      const joinedAt = new Date('2026-12-01T00:00:00.000Z');
      mocks.billingAccount.getMembership.mockResolvedValue({ billingAccountId: 'family-1', ownerId: 'owner-1' });
      mocks.billingAccount.getMembers.mockResolvedValue([
        { id: 'owner-1', name: 'Owner', email: 'owner@example.test', joinedAt, billableBytes: null },
        { id: 'user-1', name: 'Someone', email: 'someone@example.test', joinedAt, billableBytes: null },
      ]);
      mocks.billingAccount.getPendingInvites.mockResolvedValue([]);

      await expect(sut.getFamily('user-1')).resolves.toEqual({
        family: {
          id: 'family-1',
          ownerId: 'owner-1',
          members: [
            expect.objectContaining({ userId: 'owner-1', isOwner: true }),
            expect.objectContaining({ userId: 'user-1', isOwner: false }),
          ],
          invites: [],
        },
        rejoinAvailableAt: null,
      });
    });
  });

  describe('get', () => {
    it('includes the discord link', async () => {
      mocks.user.get.mockResolvedValue(user as never);
      mocks.discordLink.getByUserId.mockResolvedValue(link);

      await expect(sut.get('user-1')).resolves.toEqual({
        user,
        discordLink: { discordUserId: '123456789', discordUsername: 'someone', createdAt: link.createdAt },
      });
    });

    it('returns a null link for unlinked users', async () => {
      mocks.user.get.mockResolvedValue(user as never);
      mocks.discordLink.getByUserId.mockResolvedValue(void 0);

      await expect(sut.get('user-1')).resolves.toEqual({ user, discordLink: null });
    });
  });

  describe('linkDiscord', () => {
    it('links after verifying the user exists', async () => {
      mocks.user.get.mockResolvedValue(user as never);
      mocks.discordLink.link.mockResolvedValue(link);

      await expect(sut.linkDiscord('user-1', { discordUserId: '123456789' })).resolves.toEqual({
        discordUserId: '123456789',
        discordUsername: 'someone',
        createdAt: link.createdAt,
      });

      expect(mocks.discordLink.link).toHaveBeenCalledWith('user-1', '123456789', '');
    });
  });

  describe('unlinkDiscord', () => {
    it('rejects when no link exists', async () => {
      mocks.discordLink.unlink.mockResolvedValue(false);

      await expect(sut.unlinkDiscord('user-1')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('removes an existing link', async () => {
      mocks.discordLink.unlink.mockResolvedValue(true);

      await expect(sut.unlinkDiscord('user-1')).resolves.toBeUndefined();
    });
  });
});
