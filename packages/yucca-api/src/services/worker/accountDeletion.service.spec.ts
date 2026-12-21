import { jest } from '@jest/globals';
import { AccountDeletionService } from './accountDeletion.service.js';

describe(AccountDeletionService.name, () => {
  const logger = { info: jest.fn(), error: jest.fn() };
  const database = { tryWithLock: jest.fn() };
  const users = { getDueForDeletion: jest.fn<() => Promise<{ id: string }[]>>(), deleteAccount: jest.fn() };
  const repositories = { getStorageByUser: jest.fn<() => Promise<{ id: string; storageClusterCode: string }[]>>() };
  const purgeBucket = jest.fn<() => Promise<void>>();
  const fleet = { clusters: () => [{ siteCode: 'luke', clusterCode: 'luke-sietch', rgw: { purgeBucket } }] };

  const now = new Date('2026-12-21T12:00:00.000Z');
  let sut: AccountDeletionService;

  beforeEach(() => {
    jest.clearAllMocks();
    sut = new AccountDeletionService(
      logger as never,
      database as never,
      users as never,
      repositories as never,
      fleet as never,
    );
  });

  it('only picks accounts whose deletion was requested 25 hours ago or earlier', async () => {
    users.getDueForDeletion.mockResolvedValue([]);

    await sut.deleteDue(now);

    expect(users.getDueForDeletion).toHaveBeenCalledWith(new Date('2026-12-20T11:00:00.000Z'));
  });

  it('purges every bucket before deleting the account rows', async () => {
    users.getDueForDeletion.mockResolvedValue([{ id: 'user-1' }]);
    repositories.getStorageByUser.mockResolvedValue([
      { id: 'repository-1', storageClusterCode: 'luke-sietch' },
      { id: 'repository-2', storageClusterCode: 'luke-sietch' },
    ]);

    await sut.deleteDue(now);

    expect(purgeBucket.mock.calls).toEqual([['repository-1'], ['repository-2']]);
    expect(users.deleteAccount).toHaveBeenCalledWith('user-1', ['repository-1', 'repository-2']);
    expect(purgeBucket.mock.invocationCallOrder[1]).toBeLessThan(users.deleteAccount.mock.invocationCallOrder[0]);
  });

  it('keeps the account when a bucket cannot be purged and moves on to the next one', async () => {
    users.getDueForDeletion.mockResolvedValue([{ id: 'user-1' }, { id: 'user-2' }]);
    repositories.getStorageByUser
      .mockResolvedValueOnce([{ id: 'repository-1', storageClusterCode: 'luke-sietch' }])
      .mockResolvedValueOnce([]);
    purgeBucket.mockRejectedValueOnce(new Error('RGW down'));

    await sut.deleteDue(now);

    expect(users.deleteAccount).toHaveBeenCalledTimes(1);
    expect(users.deleteAccount).toHaveBeenCalledWith('user-2', []);
    expect(logger.error).toHaveBeenCalled();
  });

  it('keeps the account when its repository lives on a cluster without an RGW admin endpoint', async () => {
    users.getDueForDeletion.mockResolvedValue([{ id: 'user-1' }]);
    repositories.getStorageByUser.mockResolvedValue([{ id: 'repository-1', storageClusterCode: 'father-spice' }]);

    await sut.deleteDue(now);

    expect(purgeBucket).not.toHaveBeenCalled();
    expect(users.deleteAccount).not.toHaveBeenCalled();
  });

  it('purges a bucket once even when it is listed from both live and historical repositories', async () => {
    users.getDueForDeletion.mockResolvedValue([{ id: 'user-1' }]);
    repositories.getStorageByUser.mockResolvedValue([
      { id: 'repository-1', storageClusterCode: 'luke-sietch' },
      { id: 'repository-1', storageClusterCode: 'luke-sietch' },
      { id: 'deleted-repository', storageClusterCode: 'luke-sietch' },
    ]);

    await sut.deleteDue(now);

    expect(users.deleteAccount).toHaveBeenCalledWith('user-1', ['repository-1', 'deleted-repository']);
  });
});
