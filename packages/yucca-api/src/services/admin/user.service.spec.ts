import { jest } from '@jest/globals';
import { ConflictException, NotFoundException, NotImplementedException } from '@nestjs/common';
import { AuditAction } from 'src/schema/enum.js';
import { UserService } from 'src/services/admin/user.service.js';
import { Mocks, newMocks } from '../../../test/mocks.js';

describe(UserService.name, () => {
  let sut: UserService;
  let mocks: Mocks;
  let billingAdmin: { closeForAccountDeletion: jest.Mock };
  let clerk: { isConfigured: jest.Mock; deleteUser: jest.Mock };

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
    billingAdmin = { closeForAccountDeletion: jest.fn() };
    clerk = { isConfigured: jest.fn().mockReturnValue(true), deleteUser: jest.fn() };
    sut = new UserService(
      mocks.user as never,
      mocks.session as never,
      mocks.discordLink as never,
      mocks.billingAccount as never,
      billingAdmin as never,
      clerk as never,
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

  describe('update', () => {
    it('refuses to re-enable an account that is being deleted', async () => {
      mocks.user.get.mockResolvedValue({ ...user, disabled: true, deletionRequestedAt: new Date() } as never);

      await expect(sut.update('user-1', { disabled: false })).rejects.toBeInstanceOf(ConflictException);
      expect(mocks.user.update).not.toHaveBeenCalled();
    });
  });

  describe('deleteAccount', () => {
    const auth = { sub: 'staff-sub' } as never;

    beforeEach(() => {
      mocks.user.get.mockResolvedValue(user as never);
    });

    it('closes billing, disables the account and records who asked', async () => {
      await sut.deleteAccount(auth, 'user-1', { reason: 'GDPR request', deleteFromAuthProvider: false });

      expect(billingAdmin.closeForAccountDeletion).toHaveBeenCalledWith({
        userId: 'user-1',
        staffSub: 'staff-sub',
        reason: 'GDPR request',
      });
      expect(mocks.user.requestDeletion).toHaveBeenCalledWith('user-1', {
        action: AuditAction.DeleteAccount,
        userId: 'user-1',
        detail: {
          staffSub: 'staff-sub',
          reason: 'GDPR request',
          user: { id: 'user-1', sub: 'sub-1', email: 'someone@example.test' },
          deleteFromAuthProvider: false,
        },
      });
      expect(clerk.deleteUser).not.toHaveBeenCalled();
    });

    it('deletes the Clerk user by sub when asked', async () => {
      await sut.deleteAccount(auth, 'user-1', { reason: 'GDPR request', deleteFromAuthProvider: true });

      expect(clerk.deleteUser).toHaveBeenCalledWith('sub-1');
      expect(clerk.deleteUser.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.user.requestDeletion.mock.invocationCallOrder[0],
      );
    });

    it('does not schedule the deletion when Clerk refuses', async () => {
      clerk.deleteUser.mockRejectedValue(new Error('Clerk down') as never);

      await expect(
        sut.deleteAccount(auth, 'user-1', { reason: 'GDPR request', deleteFromAuthProvider: true }),
      ).rejects.toThrow('Clerk down');
      expect(mocks.user.requestDeletion).not.toHaveBeenCalled();
    });

    it('does not schedule the deletion when billing cannot be closed', async () => {
      billingAdmin.closeForAccountDeletion.mockRejectedValue(new ConflictException() as never);

      await expect(
        sut.deleteAccount(auth, 'user-1', { reason: 'GDPR request', deleteFromAuthProvider: false }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(mocks.user.requestDeletion).not.toHaveBeenCalled();
    });

    it('refuses before changing anything when Clerk is not configured', async () => {
      clerk.isConfigured.mockReturnValue(false);

      await expect(
        sut.deleteAccount(auth, 'user-1', { reason: 'GDPR request', deleteFromAuthProvider: true }),
      ).rejects.toBeInstanceOf(NotImplementedException);
      expect(billingAdmin.closeForAccountDeletion).not.toHaveBeenCalled();
      expect(mocks.user.requestDeletion).not.toHaveBeenCalled();
    });
  });
});
