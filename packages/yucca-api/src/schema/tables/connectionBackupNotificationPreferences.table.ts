import { Column, ForeignKeyColumn, type Generated, Table } from '@immich/sql-tools';
import { BackupNotificationFrequency } from 'src/schema/enum.js';
import { ConnectionTable } from './connection.table.js';

@Table({ name: 'connectionBackupNotificationPreferences' })
export class ConnectionBackupNotificationPreferencesTable {
  @ForeignKeyColumn(() => ConnectionTable, { primary: true, onUpdate: 'CASCADE', onDelete: 'CASCADE' })
  connectionId!: string;

  @Column({ type: 'boolean' })
  onSuccess!: boolean;

  @Column({ type: 'boolean' })
  onWarning!: boolean;

  @Column({ type: 'boolean' })
  onFailure!: boolean;

  @Column()
  frequency!: BackupNotificationFrequency;

  @Column({ type: 'boolean', default: true })
  onOverdue!: Generated<boolean>;

  @Column({ type: 'integer', default: 24 })
  overdueGraceHours!: Generated<number>;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  updatedAt!: Generated<Date>;
}
