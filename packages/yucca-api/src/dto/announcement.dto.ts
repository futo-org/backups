import { z } from 'zod';

export const ANNOUNCEMENT_SEVERITIES = ['info', 'success', 'warning', 'danger'] as const;
export const ANNOUNCEMENT_APPS = ['web', 'immich', 'standalone', 'macos', 'windows'] as const;

export type AnnouncementSeverity = (typeof ANNOUNCEMENT_SEVERITIES)[number];
export type AnnouncementApp = (typeof ANNOUNCEMENT_APPS)[number];

export const AnnouncementSeveritySchema = z.enum(ANNOUNCEMENT_SEVERITIES).meta({ id: 'AnnouncementSeverity' });
export const AnnouncementAppSchema = z.enum(ANNOUNCEMENT_APPS).meta({ id: 'AnnouncementApp' });
