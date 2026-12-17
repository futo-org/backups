import { featureFlagByKey } from '@common/server';
import { LoggerRepository } from '@common/server/otel';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Selectable } from 'kysely';
import {
  AdminAnnouncementDto,
  AnnouncementCreateRequestDto,
  AnnouncementListResponseDto,
  AnnouncementResponseDto,
  AnnouncementUpdateRequestDto,
} from 'src/dto/admin/announcement.dto.js';
import { AnnouncementApp, AnnouncementSeverity } from 'src/dto/announcement.dto.js';
import { AuthDto } from 'src/dto/auth.dto.js';
import { AnnouncementRepository } from 'src/repositories/announcement.repository.js';
import { TestingGroupRepository } from 'src/repositories/testingGroup.repository.js';
import { AnnouncementTable } from 'src/schema/tables/announcement.table.js';

type AnnouncementFields = AnnouncementCreateRequestDto;

@Injectable()
export class AnnouncementService {
  constructor(
    private readonly announcements: AnnouncementRepository,
    private readonly testingGroups: TestingGroupRepository,
    private readonly logger: LoggerRepository,
  ) {}

  async list(): Promise<AnnouncementListResponseDto> {
    const rows = await this.announcements.list();
    return { items: rows.map((row) => toAnnouncementDto(row)) };
  }

  async get(id: string): Promise<AnnouncementResponseDto> {
    const announcement = await this.announcements.get(id);
    if (!announcement) {
      throw new NotFoundException(`No announcement with id ${id}`);
    }
    return { announcement: toAnnouncementDto(announcement) };
  }

  async create(auth: AuthDto, dto: AnnouncementCreateRequestDto): Promise<AnnouncementResponseDto> {
    if (dto.expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException('expiresAt must be in the future');
    }
    const fields = await this.validated(dto);
    const announcement = await this.announcements.create({ ...fields, createdBy: auth.sub });
    this.logger.info(`Announcement ${announcement.id} created by ${auth.sub}`);
    return { announcement: toAnnouncementDto(announcement) };
  }

  async update(auth: AuthDto, id: string, dto: AnnouncementUpdateRequestDto): Promise<AnnouncementResponseDto> {
    const current = await this.announcements.get(id);
    if (!current) {
      throw new NotFoundException(`No announcement with id ${id}`);
    }
    const definedChanges = Object.fromEntries(Object.entries(dto).filter(([, value]) => value !== undefined));
    const fields = await this.validated({ ...toFields(current), ...definedChanges });
    const announcement = await this.announcements.update(id, fields);
    if (!announcement) {
      throw new NotFoundException(`No announcement with id ${id}`);
    }
    this.logger.info(`Announcement ${id} updated by ${auth.sub}`);
    return { announcement: toAnnouncementDto(announcement) };
  }

  async delete(auth: AuthDto, id: string): Promise<void> {
    if (!(await this.announcements.delete(id))) {
      throw new NotFoundException(`No announcement with id ${id}`);
    }
    this.logger.info(`Announcement ${id} deleted by ${auth.sub}`);
  }

  private async validated(fields: AnnouncementFields): Promise<AnnouncementFields> {
    if ((fields.linkLabel === null) !== (fields.linkUrl === null)) {
      throw new BadRequestException('linkLabel and linkUrl must be set together');
    }

    if (fields.showSignedOut && targetsUsers(fields)) {
      throw new BadRequestException(
        'Announcements that target connection types, feature flags or testing groups cannot be shown to signed-out visitors',
      );
    }

    const unknownFlags = fields.featureFlags.filter((flag) => !featureFlagByKey(flag));
    if (unknownFlags.length > 0) {
      throw new BadRequestException(`Unknown feature flags: ${unknownFlags.join(', ')}`);
    }

    const testingGroupIds = [...new Set(fields.testingGroupIds)];
    const existingGroups = new Set(await this.testingGroups.existingIds(testingGroupIds));
    const unknownGroups = testingGroupIds.filter((id) => !existingGroups.has(id));
    if (unknownGroups.length > 0) {
      throw new BadRequestException(`Unknown testing groups: ${unknownGroups.join(', ')}`);
    }

    return {
      ...fields,
      apps: [...new Set(fields.apps)],
      connectionTypes: [...new Set(fields.connectionTypes)],
      featureFlags: [...new Set(fields.featureFlags)],
      testingGroupIds,
    };
  }
}

const targetsUsers = (fields: AnnouncementFields) =>
  fields.connectionTypes.length > 0 || fields.featureFlags.length > 0 || fields.testingGroupIds.length > 0;

const toFields = (row: Selectable<AnnouncementTable>): AnnouncementFields => ({
  title: row.title,
  body: row.body,
  severity: row.severity as AnnouncementSeverity,
  dismissable: row.dismissable,
  showSignedOut: row.showSignedOut,
  linkLabel: row.linkLabel,
  linkUrl: row.linkUrl,
  expiresAt: row.expiresAt,
  apps: row.apps as AnnouncementApp[],
  connectionTypes: row.connectionTypes as AnnouncementFields['connectionTypes'],
  featureFlags: row.featureFlags,
  testingGroupIds: row.testingGroupIds,
});

const toAnnouncementDto = (row: Selectable<AnnouncementTable>): AdminAnnouncementDto => ({
  id: row.id,
  ...toFields(row),
  createdBy: row.createdBy,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});
