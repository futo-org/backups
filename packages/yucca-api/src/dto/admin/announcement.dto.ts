import { ConnectionTypes, isoDatetimeToDate, singleLineText } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { AnnouncementAppSchema, AnnouncementSeveritySchema } from 'src/dto/announcement.dto.js';
import { z } from 'zod';

const AnnouncementTargetingSchema = z.object({
  apps: z.array(AnnouncementAppSchema).max(10).describe('Apps that show it; every app when empty'),
  connectionTypes: z
    .array(z.enum(ConnectionTypes))
    .max(10)
    .describe('Users with a connection of one of these types; nobody is excluded when empty'),
  featureFlags: z
    .array(z.string())
    .max(50)
    .describe('Users with one of these flags resolved on; nobody is excluded when empty'),
  testingGroupIds: z
    .array(z.uuid())
    .max(50)
    .describe('Members of one of these testing groups; nobody is excluded when empty'),
});

const AnnouncementSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    body: z.string(),
    severity: AnnouncementSeveritySchema,
    dismissable: z.boolean(),
    showSignedOut: z.boolean().describe('Also shown to visitors who are not signed in'),
    linkLabel: z.string().nullable(),
    linkUrl: z.string().nullable(),
    expiresAt: isoDatetimeToDate,
    ...AnnouncementTargetingSchema.shape,
    createdBy: z.string(),
    createdAt: isoDatetimeToDate,
    updatedAt: isoDatetimeToDate,
  })
  .meta({ id: 'AdminAnnouncementDto' });

const AnnouncementListResponseSchema = z
  .object({ items: z.array(AnnouncementSchema) })
  .meta({ id: 'AnnouncementListResponseDto' });

const AnnouncementResponseSchema = z
  .object({ announcement: AnnouncementSchema })
  .meta({ id: 'AnnouncementResponseDto' });

const announcementFields = {
  title: singleLineText.min(1).max(200),
  body: z.string().trim().min(1).max(2000),
  severity: AnnouncementSeveritySchema,
  dismissable: z.boolean(),
  showSignedOut: z.boolean(),
  linkLabel: singleLineText.min(1).max(100).nullable(),
  linkUrl: z.httpUrl().max(2000).nullable(),
  expiresAt: isoDatetimeToDate,
};

const AnnouncementCreateRequestSchema = z
  .object({
    ...announcementFields,
    showSignedOut: announcementFields.showSignedOut.default(false),
    linkLabel: announcementFields.linkLabel.default(null),
    linkUrl: announcementFields.linkUrl.default(null),
    apps: AnnouncementTargetingSchema.shape.apps.default([]),
    connectionTypes: AnnouncementTargetingSchema.shape.connectionTypes.default([]),
    featureFlags: AnnouncementTargetingSchema.shape.featureFlags.default([]),
    testingGroupIds: AnnouncementTargetingSchema.shape.testingGroupIds.default([]),
  })
  .meta({ id: 'AnnouncementCreateRequestDto' });

const AnnouncementUpdateRequestSchema = z
  .object({ ...announcementFields, ...AnnouncementTargetingSchema.shape })
  .partial()
  .meta({ id: 'AnnouncementUpdateRequestDto' });

export class AdminAnnouncementDto extends createZodDto(AnnouncementSchema) {}
export class AnnouncementListResponseDto extends createZodDto(AnnouncementListResponseSchema) {}
export class AnnouncementResponseDto extends createZodDto(AnnouncementResponseSchema) {}
export class AnnouncementCreateRequestDto extends createZodDto(AnnouncementCreateRequestSchema) {}
export class AnnouncementUpdateRequestDto extends createZodDto(AnnouncementUpdateRequestSchema) {}
