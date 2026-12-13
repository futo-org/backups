import { UnauthorizedException } from '@nestjs/common';
import { AuthDto } from 'src/dto/auth.dto.js';
import { ConnectionService } from 'src/services/connection.service.js';
import { Mocks, newMocks } from '../../test/mocks.js';

const auth = { id: 'b6b7c231-6dc0-4bdc-82c1-92677b1e6c1c', features: {} } as AuthDto;

const connection = (id: string, type: string) => ({ id, type, userId: auth.id });

const defaultConnection = connection('default', 'immich');
const standalone = connection('standalone-new', 'standalone');
const previousStandalone = connection('standalone-old', 'standalone');
const restic = connection('restic', 'restic');

const repository = (id: string, connectionId: string, userId = auth.id) => ({ id, connectionId, userId });

describe(ConnectionService.name, () => {
  let sut: ConnectionService;
  let mocks: Mocks;

  beforeEach(() => {
    mocks = newMocks();
    sut = new ConnectionService(mocks.connection as never, mocks.repository as never);
    mocks.connection.getById.mockResolvedValue(standalone as never);
    mocks.connection.getDefault.mockResolvedValue(defaultConnection as never);
    mocks.connection.getByUser.mockResolvedValue([defaultConnection, standalone, previousStandalone, restic] as never);
  });

  describe('adopt', () => {
    it('re-parents repositories from the default connection', async () => {
      mocks.repository.getByIds.mockResolvedValue([repository('repo', defaultConnection.id)] as never);

      await expect(sut.adopt(auth, standalone.id, { repositoryIds: ['repo'] })).resolves.toEqual({
        adopted: ['repo'],
        skipped: [],
      });

      expect(mocks.repository.reparent).toHaveBeenCalledWith(['repo'], standalone.id);
    });

    it('re-parents repositories from another connection of the same type', async () => {
      mocks.repository.getByIds.mockResolvedValue([
        repository('repo-a', previousStandalone.id),
        repository('repo-b', standalone.id),
      ] as never);

      await expect(sut.adopt(auth, standalone.id, { repositoryIds: ['repo-a', 'repo-b'] })).resolves.toEqual({
        adopted: ['repo-a', 'repo-b'],
        skipped: [],
      });

      expect(mocks.repository.reparent).toHaveBeenCalledWith(['repo-a'], standalone.id);
    });

    it('moves the adoptable repositories and skips one on a connection of another type', async () => {
      mocks.repository.getByIds.mockResolvedValue([
        repository('repo-a', previousStandalone.id),
        repository('repo-b', restic.id),
      ] as never);

      await expect(sut.adopt(auth, standalone.id, { repositoryIds: ['repo-a', 'repo-b'] })).resolves.toEqual({
        adopted: ['repo-a'],
        skipped: [{ id: 'repo-b', reason: 'OTHER_CONNECTION_TYPE' }],
      });
      expect(mocks.repository.reparent).toHaveBeenCalledWith(['repo-a'], standalone.id);
    });

    it('skips missing repositories and moves the rest', async () => {
      mocks.repository.getByIds.mockResolvedValue([repository('repo-a', previousStandalone.id)] as never);

      await expect(sut.adopt(auth, standalone.id, { repositoryIds: ['repo-a', 'gone'] })).resolves.toEqual({
        adopted: ['repo-a'],
        skipped: [{ id: 'gone', reason: 'NOT_FOUND' }],
      });
      expect(mocks.repository.reparent).toHaveBeenCalledWith(['repo-a'], standalone.id);
    });

    it("skips another user's repositories as not found", async () => {
      mocks.repository.getByIds.mockResolvedValue([repository('repo', previousStandalone.id, 'someone-else')] as never);

      await expect(sut.adopt(auth, standalone.id, { repositoryIds: ['repo'] })).resolves.toEqual({
        adopted: [],
        skipped: [{ id: 'repo', reason: 'NOT_FOUND' }],
      });
      expect(mocks.repository.reparent).not.toHaveBeenCalled();
    });

    it('does not create a default connection', async () => {
      mocks.connection.getDefault.mockResolvedValue(undefined);
      mocks.connection.getByUser.mockResolvedValue([standalone, previousStandalone] as never);
      mocks.repository.getByIds.mockResolvedValue([repository('repo', previousStandalone.id)] as never);

      await sut.adopt(auth, standalone.id, { repositoryIds: ['repo'] });

      expect(mocks.connection.getOrCreateDefault).not.toHaveBeenCalled();
      expect(mocks.connection.create).not.toHaveBeenCalled();
      expect(mocks.repository.reparent).toHaveBeenCalledWith(['repo'], standalone.id);
    });

    it("refuses to adopt into another user's connection", async () => {
      mocks.connection.getById.mockResolvedValue({ ...standalone, userId: 'someone-else' } as never);

      await expect(sut.adopt(auth, standalone.id, { repositoryIds: ['repo'] })).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(mocks.repository.reparent).not.toHaveBeenCalled();
    });
  });
});
