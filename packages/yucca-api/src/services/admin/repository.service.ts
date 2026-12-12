import { Injectable, InternalServerErrorException, NotImplementedException } from '@nestjs/common';
import {
  RepositoryCreateRequestDto,
  RepositoryCreateResponseDto,
  RepositoryGetResponseDto,
  RepositoryListQueryDto,
  RepositoryListResponseDto,
  RepositoryUpdateRequestDto,
  RepositoryUpdateResponseDto,
  RepositoryUrlResponseDto,
} from 'src/dto/admin/repository.dto.js';
import { ConnectionRepository } from 'src/repositories/connection.repository.js';
import { RepositoryRepository } from 'src/repositories/repository.repository.js';
import { ResticJwtRepository } from 'src/repositories/resticJwt.repository.js';
import { TopologyRepository } from 'src/repositories/topology.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { resolveLimit } from 'src/utils/pagination.js';

const serviceUser = {
  sub: 'yucca-admin-service',
  name: 'Admin service',
  email: 'admin-service@yucca.invalid',
};

@Injectable()
export class RepositoryService {
  constructor(
    private readonly repositories: RepositoryRepository,
    private readonly users: UserRepository,
    private readonly connections: ConnectionRepository,
    private readonly resticJwt: ResticJwtRepository,
    private readonly topology: TopologyRepository,
  ) {}

  list(query: RepositoryListQueryDto): Promise<RepositoryListResponseDto> {
    return this.repositories.list({
      cursor: query.cursor,
      limit: resolveLimit(query.limit),
      sort: query.sort ?? 'name',
      order: query.order ?? 'asc',
      userId: query.userId,
      q: query.q || undefined,
      connectionType: query.connectionType,
      siteCode: query.siteCode || undefined,
      worm: query.worm === undefined ? undefined : query.worm === 'true',
      status: query.status,
    });
  }

  async get(id: string): Promise<RepositoryGetResponseDto> {
    return { repository: await this.repositories.getWithOwner(id) };
  }

  async create(dto: RepositoryCreateRequestDto): Promise<RepositoryCreateResponseDto> {
    const site = this.topology.getSite(dto.site);
    const cluster = this.topology.getActiveCluster(site);

    let userId = dto.userId;
    let connection: { type: string; name: string };
    if (userId) {
      const type = dto.connectionType ?? 'restic';
      const names: Record<string, string> = { restic: 'Manual restic', immich: 'Immich' };
      connection = { type, name: names[type] ?? type };
    } else {
      const user = (await this.users.getBySub(serviceUser.sub)) ?? (await this.users.create(serviceUser));
      userId = user.id;
      connection = { type: 'restic', name: 'admin' };
    }
    const { id: connectionId } = await this.connections.getOrCreateByType(userId, connection.type, connection.name);
    const { id } = await this.repositories.create({
      name: dto.name,
      userId,
      connectionId,
      worm: dto.worm ?? false,
      siteCode: site.code,
      storageClusterCode: cluster.code,
    });
    return { repository: await this.repositories.getWithOwner(id) };
  }

  async url(id: string): Promise<RepositoryUrlResponseDto> {
    if (!this.resticJwt.isConfigured()) {
      throw new NotImplementedException('RESTIC_JWT_HYBRID_PRIVATE_KEY or RESTIC_JWT_PRIVATE_KEY is not configured');
    }
    const repository = await this.repositories.getWithOwner(id);
    const site = this.topology.getSite(repository.siteCode);
    const token = this.resticJwt.sign({
      user: repository.user.id,
      repository: repository.id,
      writeOnce: repository.worm,
      storageCluster: repository.storageClusterCode,
      connection: repository.connectionType,
    });

    const url = new URL(site.rest_url);
    url.username = 'restic';
    url.password = token;
    url.pathname = repository.id;

    return { url: `rest:${url.href}` };
  }

  async update(id: string, dto: RepositoryUpdateRequestDto): Promise<RepositoryUpdateResponseDto> {
    await this.repositories.update(id, dto);
    return { repository: await this.repositories.getWithOwner(id) };
  }

  delete(_id: string): Promise<void> {
    return Promise.reject(new InternalServerErrorException('unimplemented - must talk to S3'));
  }
}
