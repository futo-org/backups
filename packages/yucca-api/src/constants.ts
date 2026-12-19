import { SECONDS_PER_DAY } from '@common/server';
import { Duration } from 'luxon';
import type { BackupNotificationPreferences } from 'src/repositories/backupNotification.repository.js';
import { BackupNotificationFrequency } from 'src/schema/enum.js';

export const BILLING_GRACE_PERIOD_DAYS = 7;
export const BILLING_RETENTION_DAYS = 30;
export const BILLING_DELETION_DAYS = 90;
export const BILLING_REMINDER_DAYS = [14, 7, 3, 1];
export const BILLING_NOTICE_LOOKBACK_DAYS = 7;
export const PAYMENT_PENDING_MS = 15 * 60_000;
export const IP_CONFIRMATION_MS = 60 * 60_000;
export const RECONCILE_DAYS = 35;
export const PAID_AT_BACKFILL_LIMIT = 200;
export const NEVER_METERED = new Date(0);
export const STRIPE_MAX_EVENT_AGE_DAYS = 35;
export const STRIPE_DECIMAL_PLACES = 12;
export const PRICE_UNIT = 'TB-month';
export const MB = 1_000_000;
export const MB_PER_TB = 1_000_000;
export const SECONDS_PER_MONTH = (365.25 / 12) * SECONDS_PER_DAY;
export const INVITE_TTL = Duration.fromObject({ days: 14 });
export const REGION_GROUPINGS = new Set(['EU', 'EZ', 'QO', 'UN', 'XA', 'XB', 'ZZ']);
export const LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];

export const DEFAULT_BACKUP_NOTIFICATIONS: BackupNotificationPreferences = {
  onSuccess: false,
  onWarning: false,
  onFailure: true,
  frequency: BackupNotificationFrequency.StatusChange,
  onOverdue: true,
  overdueGraceHours: 24,
};

export const INVITE_SOURCES = ['discord', 'email', 'other'] as const;
export const INVITE_STATES = ['staged', 'invited', 'used'] as const;

export type InviteSource = (typeof INVITE_SOURCES)[number];
export type InviteState = (typeof INVITE_STATES)[number];

export const API_OPENAPI = {
  title: 'yucca',
  description: 'yucca API',
  outputPath: '../yucca-api-client/openapi-specs.json',
};
export const ADMIN_OPENAPI = {
  title: 'yucca-admin',
  description: 'yucca admin API',
  outputPath: '../admin-web/openapi-specs.json',
};
