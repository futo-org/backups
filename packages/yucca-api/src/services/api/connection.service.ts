import { connectionTypeFlag } from '@common/server';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Scope,
  UnauthorizedException,
} from '@nestjs/common';
import { Selectable } from 'kysely';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import {
  ConnectionAdoptRequestDto,
  ConnectionCreateRequestDto,
  ConnectionListResponseDto,
  ConnectionResponseDto,
  ConnectionUpdateRequestDto,
} from 'src/dto/api/connection.dto.js';
import { ConnectionRepository } from 'src/repositories/connection.repository.js';
import { RepositoryRepository } from 'src/repositories/repository.repository.js';
import { AuditAction } from 'src/schema/enum.js';
import { TicketTable } from 'src/schema/tables/ticket.table.js';
import {
  ConnectionHasWriteOnceRepositoriesException,
  ConnectionOwnsRepositoriesException,
  FeatureNotEnabledException,
} from 'src/utils/exceptions.js';

@Injectable({ scope: Scope.REQUEST })
export class ConnectionService {
  constructor(
    private readonly connections: ConnectionRepository,
    private readonly repositories: RepositoryRepository,
  ) {}

  async list(auth: AuthDto): Promise<ConnectionListResponseDto> {
    const rows = await this.connections.getByUserWithRepositoryCounts(auth.id);
    return {
      connections: rows.map((row) => ({
        ...row,
        repositoryCount: Number(row.repositoryCount ?? 0),
        sessionCount: Number(row.sessionCount ?? 0),
        sizeBytes: Number(row.sizeBytes ?? 0),
        objectCount: Number(row.objectCount ?? 0),
        billableBytes: Number(row.billableBytes ?? 0),
      })),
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

  async delete(auth: AuthDto, id: string, force: boolean) {
    await this.getOwned(auth, id);

    const { connections } = await this.list(auth);
    const connection = connections.find((row) => row.id === id);
    if (connection && connection.repositoryCount > 0) {
      throw new ConnectionOwnsRepositoriesException();
    }

    if (!force && connection && connection.sessionCount > 0 && id !== auth.connectionId) {
      throw new ConflictException('Connection is in use by a signed-in device; sign it out first');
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

  async adopt(auth: AuthDto, id: string, dto: ConnectionAdoptRequestDto) {
    const target = await this.getOwned(auth, id);
    const defaultConnection = await this.connections.getOrCreateDefault(auth.id);
    const owned = await this.connections.getByUser(auth.id);
    const adoptableFrom = new Set([
      defaultConnection.id,
      ...owned.filter(({ type }) => type === target.type).map((connection) => connection.id),
    ]);

    const repositories = await this.repositories.getByIds(dto.repositoryIds);
    if (repositories.length !== dto.repositoryIds.length) {
      throw new NotFoundException('One or more repositories do not exist');
    }
    for (const repository of repositories) {
      if (repository.userId !== auth.id) {
        throw new UnauthorizedException();
      }
      if (repository.connectionId === target.id) {
        continue;
      }
      if (!adoptableFrom.has(repository.connectionId)) {
        throw new BadRequestException(
          `Repository ${repository.id} belongs to a connection of another type; only repositories on the default connection or on a ${target.type} connection can be adopted`,
        );
      }
    }

    await this.repositories.reparent(dto.repositoryIds, target.id);
  }
}

const isForeignKeyViolation = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === '23503';
