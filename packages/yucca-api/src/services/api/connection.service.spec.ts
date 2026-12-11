import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import { ConnectionService } from 'src/services/api/connection.service.js';
import { Mocks, newMocks } from '../../../test/mocks.js';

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
    mocks.connection.getOrCreateDefault.mockResolvedValue(defaultConnection as never);
    mocks.connection.getByUser.mockResolvedValue([defaultConnection, standalone, previousStandalone, restic] as never);
  });

  describe('adopt', () => {
    it('re-parents repositories from the default connection', async () => {
      mocks.repository.getByIds.mockResolvedValue([repository('repo', defaultConnection.id)] as never);

      await sut.adopt(auth, standalone.id, { repositoryIds: ['repo'] });

      expect(mocks.repository.reparent).toHaveBeenCalledWith(['repo'], standalone.id);
    });

    it('re-parents repositories from another connection of the same type', async () => {
      mocks.repository.getByIds.mockResolvedValue([
        repository('repo-a', previousStandalone.id),
        repository('repo-b', standalone.id),
      ] as never);

      await sut.adopt(auth, standalone.id, { repositoryIds: ['repo-a', 'repo-b'] });

      expect(mocks.repository.reparent).toHaveBeenCalledWith(['repo-a', 'repo-b'], standalone.id);
    });

    it('refuses repositories on a connection of another type', async () => {
      mocks.repository.getByIds.mockResolvedValue([
        repository('repo-a', previousStandalone.id),
        repository('repo-b', restic.id),
      ] as never);

      await expect(sut.adopt(auth, standalone.id, { repositoryIds: ['repo-a', 'repo-b'] })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mocks.repository.reparent).not.toHaveBeenCalled();
    });

    it("refuses another user's repositories", async () => {
      mocks.repository.getByIds.mockResolvedValue([repository('repo', previousStandalone.id, 'someone-else')] as never);

      await expect(sut.adopt(auth, standalone.id, { repositoryIds: ['repo'] })).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(mocks.repository.reparent).not.toHaveBeenCalled();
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
