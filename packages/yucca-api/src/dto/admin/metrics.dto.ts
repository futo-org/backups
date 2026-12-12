import { BackupStatus } from 'src/schema/enum.js';
import z from 'zod';

export const BackupStatusSchema = z.enum(BackupStatus).meta({ id: 'BackupStatus' });
