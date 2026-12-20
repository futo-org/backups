import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import { UserSessionListResponseDto, UserSessionRevokeOthersResponseDto } from 'src/dto/api/session.dto.js';
import { SessionRepository } from 'src/repositories/session.repository.js';
import { requireSession } from 'src/utils/apiToken.js';

const sessionKind = (kind: string | null) => (kind === 'web' || kind === 'device' ? kind : null);

@Injectable()
export class SessionService {
  constructor(private readonly sessions: SessionRepository) {}

  async list(auth: AuthDto): Promise<UserSessionListResponseDto> {
    const rows = await this.sessions.getActivityByUser(auth.id);
    return {
      sessions: rows.map(({ connectionId, connectionName, connectionType, kind, ...row }) => ({
        ...row,
        kind: sessionKind(kind),
        current: row.id === auth.sessionId,
        connection:
          connectionId && connectionName && connectionType
            ? { id: connectionId, name: connectionName, type: connectionType }
            : null,
      })),
    };
  }

  async revoke(auth: AuthDto, id: string): Promise<void> {
    if (id === auth.sessionId) {
      throw new BadRequestException('Use logout to end the current session');
    }
    if (!(await this.sessions.deleteOwned(auth.id, id))) {
      throw new NotFoundException(`No session with id ${id}`);
    }
  }

  async revokeOtherWebSessions(auth: AuthDto): Promise<UserSessionRevokeOthersResponseDto> {
    return { revoked: await this.sessions.deleteOtherWebSessions(auth.id, requireSession(auth)) };
  }
}
