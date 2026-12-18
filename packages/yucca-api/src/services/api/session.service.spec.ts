import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import { SessionService } from 'src/services/api/session.service.js';
import { Mocks, newMocks } from '../../../test/mocks.js';

const auth = { id: 'user', sessionId: 'current', features: {} } as unknown as AuthDto;

const row = (id: string, kind: string | null, connection?: { id: string; name: string; type: string }) => ({
  id,
  kind,
  createdAt: null,
  lastSeenAt: null,
  lastSeenIp: null,
  userAgent: null,
  connectionId: connection?.id ?? null,
  connectionName: connection?.name ?? null,
  connectionType: connection?.type ?? null,
});

describe(SessionService.name, () => {
  let sut: SessionService;
  let mocks: Mocks;

  beforeEach(() => {
    mocks = newMocks();
    sut = new SessionService(mocks.session as never);
  });

  describe('list', () => {
    it('marks the current session and nests the bound connection', async () => {
      mocks.session.getActivityByUser.mockResolvedValue([
        row('current', 'web'),
        row('nas', 'device', { id: 'connection', name: 'nas.example.com', type: 'standalone' }),
      ] as never);

      const { sessions } = await sut.list(auth);

      expect(sessions).toEqual([
        expect.objectContaining({ id: 'current', kind: 'web', current: true, connection: null }),
        expect.objectContaining({
          id: 'nas',
          kind: 'device',
          current: false,
          connection: { id: 'connection', name: 'nas.example.com', type: 'standalone' },
        }),
      ]);
    });

    it('leaves the kind of legacy sessions unknown', async () => {
      mocks.session.getActivityByUser.mockResolvedValue([row('legacy', null)] as never);

      const { sessions } = await sut.list(auth);

      expect(sessions[0].kind).toBeNull();
    });
  });

  describe('revoke', () => {
    it('deletes a session the user owns', async () => {
      mocks.session.deleteOwned.mockResolvedValue(true);

      await sut.revoke(auth, 'other');

      expect(mocks.session.deleteOwned).toHaveBeenCalledWith('user', 'other');
    });

    it('404s a session the user does not own', async () => {
      mocks.session.deleteOwned.mockResolvedValue(false);

      await expect(sut.revoke(auth, 'someone-elses')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('refuses the current session', async () => {
      await expect(sut.revoke(auth, 'current')).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.session.deleteOwned).not.toHaveBeenCalled();
    });
  });

  it('signs out other web sessions only', async () => {
    mocks.session.deleteOtherWebSessions.mockResolvedValue(2);

    await expect(sut.revokeOtherWebSessions(auth)).resolves.toEqual({ revoked: 2 });
    expect(mocks.session.deleteOtherWebSessions).toHaveBeenCalledWith('user', 'current');
  });
});
