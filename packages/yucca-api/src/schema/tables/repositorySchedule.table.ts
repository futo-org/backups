import { Column, ForeignKeyColumn, type Generated, Table } from '@immich/sql-tools';
import { RepositoryTable } from './repository.table.js';

export interface BackupSchedule {
  cron: string;
  timezone: string;
}

@Table({ name: 'repositorySchedules' })
export class RepositoryScheduleTable {
  @ForeignKeyColumn(() => RepositoryTable, { primary: true, onUpdate: 'CASCADE', onDelete: 'CASCADE' })
  repositoryId!: string;

  @Column({ type: 'jsonb' })
  schedules!: BackupSchedule[];

  @Column({ type: 'boolean' })
  paused!: boolean;

  @Column({ type: 'integer' })
  graceSeconds!: number;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  updatedAt!: Generated<Date>;

  @Column({ type: 'timestamp with time zone', nullable: true })
  overdueSince!: Date | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  overdueNotifiedAt!: Date | null;
}
