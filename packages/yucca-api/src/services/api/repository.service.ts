import { JwtRepository } from '@common/server/jwt';
import { WideContextRepository } from '@common/server/otel';
import { BadRequestException, Injectable, Scope } from '@nestjs/common';
import { Selectable } from 'kysely';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import { RepositoryCreateRequestDto, RepositoryUpdateRequestDto } from 'src/dto/api/repository.dto.js';
import { RepositoryScheduleRequestDto } from 'src/dto/api/repositorySchedule.dto.js';
import { ConnectionRepository } from 'src/repositories/connection.repository.js';
import { RepositoryRepository } from 'src/repositories/repository.repository.js';
import { RepositoryScheduleRepository } from 'src/repositories/repositorySchedule.repository.js';
import { TopologyRepository } from 'src/repositories/topology.repository.js';
import { AuditAction } from 'src/schema/enum.js';
import { TicketTable } from 'src/schema/tables/ticket.table.js';
import { BillingService } from 'src/services/billing.service.js';
import { normalizeSchedules } from 'src/utils/backupSchedule.js';
import { ensureOwned } from 'src/utils/repository.js';

@Injectable({ scope: Scope.REQUEST })
export class RepositoryService {
  constructor(
    private readonly jwt: JwtRepository,
    private readonly repositoryRepository: RepositoryRepository,
    private readonly wideContext: WideContextRepository,
    private readonly connection: ConnectionRepository,
    private readonly topology: TopologyRepository,
    private readonly billing: BillingService,
    private readonly repositorySchedules: RepositoryScheduleRepository,
  ) {}

  async create(auth: AuthDto, { site: siteCode, ...dto }: RepositoryCreateRequestDto) {
    await this.billing.ensureBackupAllowed(auth);

    const site = this.topology.getSite(siteCode);
    const cluster = this.topology.getActiveCluster(site);

    let connectionId = auth.connectionId;
    if (!connectionId) {
      const connection = await this.connection.getOrCreateDefault(auth.id);
      connectionId = connection.id;
    }

    return this.repositoryRepository.create({
      userId: auth.id,
      connectionId,
      ...dto,
      siteCode: site.code,
      storageClusterCode: cluster.code,
    });
  }

  async get(auth: AuthDto, id: string) {
    return this.getOwned(auth.id, id);
  }

  private async getOwned(userId: string, id: string) {
    return ensureOwned(await this.repositoryRepository.find(id), userId, id);
  }

  async getAll(auth: AuthDto) {
    return { repositories: await this.repositoryRepository.getByUser(auth.id) };
  }

  async update(auth: AuthDto, id: string, dto: RepositoryUpdateRequestDto) {
    const repository = await this.get(auth, id);

    if (repository.worm && typeof dto.worm === 'boolean' && dto.worm !== repository.worm) {
      throw new BadRequestException('Refusing to disable write-only on repository, use DELETE /repository/:id/worm');
    }

    return { repository: await this.repositoryRepository.update(id, dto) };
  }

  async updateSchedule(auth: AuthDto, id: string, { schedules, ...dto }: RepositoryScheduleRequestDto) {
    await this.getOwned(auth.id, id);
    await this.repositorySchedules.save(id, { ...dto, schedules: normalizeSchedules(schedules) });
  }

  async disableWorm(ticket: Selectable<TicketTable>, id: string) {
    const repository = await this.getOwned(ticket.userId, id);
    if (!repository.worm) {
      throw new BadRequestException('Repository is not write-only');
    }

    await this.repositoryRepository.disableWorm(id, {
      action: AuditAction.DisableWorm,
      userId: ticket.userId,
      detail: { ticket: { id: ticket.id, validAt: ticket.validAt }, repository },
    });
  }

  async createUrl(auth: AuthDto, id: string) {
    const repository = await this.get(auth, id);
    await this.billing.ensureBackupAllowed(auth);

    const site = this.topology.getSite(repository.siteCode);

    const token = this.jwt.sign({
      user: auth.id,
      repository: repository.id,
      writeOnce: repository.worm,
      storageCluster: repository.storageClusterCode,
      connection: repository.connectionType,
    });

    this.wideContext.addContext('repositoryId', repository.id);

    const url = new URL(site.rest_url);
    url.username = 'restic';
    url.password = token;
    url.pathname = repository.id;

    return { url: `rest:${url.href}` };
  }

  async delete(ticket: Selectable<TicketTable>, id: string) {
    const repository = await this.getOwned(ticket.userId, id);
    await this.repositoryRepository.delete(id, {
      action: AuditAction.DeleteRepository,
      userId: ticket.userId,
      detail: { ticket: { id: ticket.id, validAt: ticket.validAt }, repository },
    });
  }
}
