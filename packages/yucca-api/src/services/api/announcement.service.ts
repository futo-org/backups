import { Injectable } from '@nestjs/common';
import { Selectable } from 'kysely';
import { AnnouncementSeverity } from 'src/dto/announcement.dto.js';
import { AnnouncementDto, AnnouncementListDto, AnnouncementListQueryDto } from 'src/dto/api/announcement.dto.js';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import { AnnouncementRepository } from 'src/repositories/announcement.repository.js';
import { AnnouncementTable } from 'src/schema/tables/announcement.table.js';

const severityRank: Record<AnnouncementSeverity, number> = { danger: 0, warning: 1, success: 2, info: 3 };

@Injectable()
export class AnnouncementService {
  constructor(private readonly announcements: AnnouncementRepository) {}

  async list(auth: AuthDto | undefined, { app }: AnnouncementListQueryDto): Promise<AnnouncementListDto> {
    const rows = await this.announcements.listActiveFor({
      app,
      userId: auth?.id ?? null,
      enabledFlags: Object.entries(auth?.features ?? {})
        .filter(([, enabled]) => enabled)
        .map(([flag]) => flag),
    });
    const items = rows.map((row) => toAnnouncementDto(row));
    items.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);
    return { items };
  }
}

const toAnnouncementDto = (row: Selectable<AnnouncementTable>): AnnouncementDto => ({
  id: row.id,
  title: row.title,
  body: row.body,
  severity: row.severity as AnnouncementSeverity,
  dismissable: row.dismissable,
  link: row.linkLabel && row.linkUrl ? { label: row.linkLabel, url: row.linkUrl } : null,
  expiresAt: row.expiresAt,
});
