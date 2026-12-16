import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const AnnouncementSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    body: z.string().describe('Plain text; may contain line breaks'),
    severity: z.enum(['info', 'success', 'warning', 'danger']).meta({ id: 'AnnouncementSeverity' }),
    dismissable: z.boolean().describe('Dismissals are remembered locally, keyed by id'),
    link: z.object({ label: z.string(), url: z.string() }).nullable(),
    expiresAt: z.string(),
  })
  .meta({ id: 'AnnouncementDto' });

const AnnouncementListQuerySchema = z
  .object({ app: z.enum(['immich', 'standalone']).meta({ id: 'AnnouncementHost' }) })
  .meta({ id: 'AnnouncementListQueryDto' });

const AnnouncementListResponseSchema = z
  .object({ items: z.array(AnnouncementSchema).describe('Most severe first; empty when FUTO Backups is unreachable') })
  .meta({ id: 'AnnouncementListResponseDto' });

export class AnnouncementDto extends createZodDto(AnnouncementSchema) {}
export class AnnouncementListQueryDto extends createZodDto(AnnouncementListQuerySchema) {}
export class AnnouncementListResponseDto extends createZodDto(AnnouncementListResponseSchema) {}
