import { isoDatetimeToDate } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { AnnouncementAppSchema, AnnouncementSeveritySchema } from 'src/dto/announcement.dto.js';
import { z } from 'zod';

const AnnouncementSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    body: z.string().describe('Plain text; may contain line breaks'),
    severity: AnnouncementSeveritySchema,
    dismissable: z.boolean().describe('Clients remember dismissals locally, keyed by id'),
    link: z.object({ label: z.string(), url: z.string() }).nullable(),
    expiresAt: isoDatetimeToDate,
  })
  .meta({ id: 'AnnouncementDto' });

const AnnouncementListQuerySchema = z
  .object({ app: AnnouncementAppSchema.describe('The app asking, matched against the targeted apps') })
  .meta({ id: 'AnnouncementListQueryDto' });

const AnnouncementListSchema = z
  .object({ items: z.array(AnnouncementSchema).describe('Most severe first, then newest first') })
  .meta({ id: 'AnnouncementListDto' });

export class AnnouncementDto extends createZodDto(AnnouncementSchema) {}
export class AnnouncementListQueryDto extends createZodDto(AnnouncementListQuerySchema) {}
export class AnnouncementListDto extends createZodDto(AnnouncementListSchema) {}
