import { connectionTypeFlag } from '@common/server';
import { ConflictException, Injectable, NotFoundException, Scope, UnauthorizedException } from '@nestjs/common';
import { Selectable } from 'kysely';
import { AuthDto } from 'src/dto/auth.dto.js';
import {
  ConnectionAdoptRequestDto,
  ConnectionAdoptResponseDto,
  ConnectionCreateRequestDto,
  ConnectionListResponseDto,
  ConnectionResponseDto,
  ConnectionUpdateRequestDto,
} from 'src/dto/connection.dto.js';
import { AuditAction, ConnectionAdoptSkipReason } from 'src/enum.js';
import { ConnectionRepository } from 'src/repositories/connection.repository.js';
import { RepositoryRepository } from 'src/repositories/repository.repository.js';
import { TicketTable } from 'src/schema/tables/ticket.table.js';
import {
  ConnectionHasWriteOnceRepositoriesException,
  ConnectionInUseException,
  ConnectionOwnsRepositoriesException,
  FeatureNotEnabledException,
} from 'src/utils/exceptions.js';

type ConnectionDeleteOptions = { force?: boolean; confirmInUse?: boolean };

const IN_USE_WINDOW_MS = 15 * 60 * 1000;

const isInUse = (sessionCount: number, lastSeenAt: Date | null) =>
  sessionCount > 0 && lastSeenAt !== null && Date.now() - lastSeenAt.getTime() < IN_USE_WINDOW_MS;

@Injectable({ scope: Scope.REQUEST })
export class ConnectionService {
  constructor(
    private readonly connections: ConnectionRepository,
    private readonly repositories: RepositoryRepository,
  ) {}

  async list(auth: AuthDto): Promise<ConnectionListResponseDto> {
    const rows = await this.connections.getByUserWithRepositoryCounts(auth.id);
    return {
      connections: rows.map((row) => {
        const sessionCount = Number(row.sessionCount ?? 0);
        return {
          ...row,
          repositoryCount: Number(row.repositoryCount ?? 0),
          sessionCount,
          inUse: isInUse(sessionCount, row.lastSeenAt),
          sizeBytes: Number(row.sizeBytes ?? 0),
          objectCount: Number(row.objectCount ?? 0),
          billableBytes: Number(row.billableBytes ?? 0),
        };
      }),
    };
  }

  private async getOwned(auth: AuthDto, id: string) {
    const connection = await this.connections.getById(id);
    if (!connection) {
      throw new NotFoundException(`No connection with id ${id}`);
    }
    if (connection.userId !== auth.id) {
      throw new UnauthorizedException();
    }
    return connection;
  }

  async create(auth: AuthDto, dto: ConnectionCreateRequestDto): Promise<ConnectionResponseDto> {
    const flag = connectionTypeFlag(dto.type);
    if (flag && !auth.features[flag]) {
      throw new FeatureNotEnabledException(flag);
    }
    const connection = await this.connections.create({ userId: auth.id, type: dto.type, name: dto.name });
    return {
      connection: {
        ...connection,
        repositoryCount: 0,
        sessionCount: 0,
        inUse: false,
        sizeBytes: 0,
        objectCount: 0,
        billableBytes: 0,
      },
    };
  }

  async update(auth: AuthDto, id: string, dto: ConnectionUpdateRequestDto) {
    await this.getOwned(auth, id);
    return this.connections.update(id, { name: dto.name });
  }

  async delete(auth: AuthDto, id: string, { force = false, confirmInUse = false }: ConnectionDeleteOptions) {
    await this.getOwned(auth, id);

    const { connections } = await this.list(auth);
    const connection = connections.find((row) => row.id === id);
    if (connection && connection.repositoryCount > 0) {
      throw new ConnectionOwnsRepositoriesException();
    }

    if (connection && connection.sessionCount > 0 && id !== auth.connectionId) {
      if (!force) {
        throw new ConflictException('Connection is in use by a signed-in device; sign it out first');
      }
      if (connection.inUse && !confirmInUse) {
        throw new ConnectionInUseException();
      }
    }

    try {
      await this.connections.delete(id);
    } catch (error) {
      if (isForeignKeyViolation(error)) {
        throw new ConnectionOwnsRepositoriesException();
      }
      throw error;
    }
  }

  async deleteWithRepositories(ticket: Selectable<TicketTable>, id: string) {
    const connection = await this.connections.getById(id);
    if (connection?.userId !== ticket.userId) {
      throw new NotFoundException(`No connection with id ${id}`);
    }

    await this.connections.deleteWithRepositories(id, (repositories) => {
      if (repositories.some(({ worm }) => worm)) {
        throw new ConnectionHasWriteOnceRepositoriesException();
      }
      return repositories.map((repository) => ({
        action: AuditAction.DeleteRepository,
        userId: ticket.userId,
        detail: { ticket: { id: ticket.id, validAt: ticket.validAt }, repository },
      }));
    });
  }

  async adopt(auth: AuthDto, id: string, dto: ConnectionAdoptRequestDto): Promise<ConnectionAdoptResponseDto> {
    const target = await this.getOwned(auth, id);
    const defaultConnection = await this.connections.getDefault(auth.id);
    const owned = await this.connections.getByUser(auth.id);
    const adoptableFrom = new Set([
      ...(defaultConnection ? [defaultConnection.id] : []),
      ...owned.filter(({ type }) => type === target.type).map((connection) => connection.id),
    ]);

    const requestedIds = new Set(dto.repositoryIds.map((repositoryId) => repositoryId.toLowerCase()));
    const found = await this.repositories.getByIds([...requestedIds]);
    const repositories = new Map(
      found.filter(({ userId }) => userId === auth.id).map((repository) => [repository.id, repository]),
    );

    const response: ConnectionAdoptResponseDto = { adopted: [], skipped: [] };
    const moved: string[] = [];
    for (const repositoryId of requestedIds) {
      const repository = repositories.get(repositoryId);
      if (!repository) {
        response.skipped.push({ id: repositoryId, reason: ConnectionAdoptSkipReason.NotFound });
        continue;
      }
      if (repository.connectionId !== target.id && !adoptableFrom.has(repository.connectionId)) {
        response.skipped.push({ id: repositoryId, reason: ConnectionAdoptSkipReason.OtherConnectionType });
        continue;
      }
      if (repository.connectionId !== target.id) {
        moved.push(repositoryId);
      }
      response.adopted.push(repositoryId);
    }

    if (moved.length > 0) {
      await this.repositories.reparent(moved, target.id);
    }

    return response;
  }
}

const isForeignKeyViolation = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === '23503';
