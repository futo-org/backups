import { ConnectionTypes } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { BackupNotificationFrequency } from 'src/schema/enum.js';
import { z } from 'zod';

const BackupNotificationPreferencesSchema = z
  .object({
    onSuccess: z.boolean(),
    onWarning: z.boolean(),
    onFailure: z.boolean(),
    frequency: z
      .enum(BackupNotificationFrequency)
      .meta({ id: 'BackupNotificationFrequency' })
      .describe('`every`: email each matching result. `change`: only when a result differs from the previous one.'),
    onOverdue: z.boolean().describe('Email when no backup succeeds by the time the reported schedule expects one.'),
    overdueGraceHours: z
      .int()
      .min(1)
      .max(336)
      .describe('How long after a scheduled run to wait for a successful backup before emailing.'),
  })
  .meta({ id: 'BackupNotificationPreferencesDto' });

const BackupNotificationPreferencesUpdateSchema = BackupNotificationPreferencesSchema.partial({
  onOverdue: true,
  overdueGraceHours: true,
}).meta({ id: 'BackupNotificationPreferencesUpdateDto' });

const ConnectionBackupNotificationsSchema = z
  .object({
    connectionId: z.string(),
    connectionName: z.string(),
    connectionType: z.string().meta({ enum: ConnectionTypes }),
    override: BackupNotificationPreferencesSchema.nullable().describe('Null when the connection uses the defaults.'),
    reportsSchedule: z
      .boolean()
      .describe('A repository of this connection reported its backup schedule, so missed backups are detected.'),
  })
  .meta({ id: 'ConnectionBackupNotificationsDto' });

const BackupNotificationSettingsSchema = z
  .object({
    email: z.string().describe('Where notifications are sent.'),
    emailEnabled: z.boolean().describe('Email delivery is configured on this deployment.'),
    defaults: BackupNotificationPreferencesSchema,
    connections: z.array(ConnectionBackupNotificationsSchema),
  })
  .meta({ id: 'BackupNotificationSettingsDto' });

export class BackupNotificationPreferencesUpdateDto extends createZodDto(BackupNotificationPreferencesUpdateSchema) {}
export class BackupNotificationSettingsDto extends createZodDto(BackupNotificationSettingsSchema) {}
