import { Column, ForeignKeyColumn, Table } from '@immich/sql-tools';
import type { SpeedTestTrigger } from 'src/enum.js';
import type { SpeedTestMeasurement } from 'src/types/speedTest.js';
import { ConnectionTable } from './connection.table.js';
import { UserTable } from './user.table.js';

@Table({ name: 'speedTestResults' })
export class SpeedTestResultTable {
  @Column({ primary: true, type: 'uuid' })
  id!: string;

  @ForeignKeyColumn(() => UserTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', index: true })
  userId!: string;

  @ForeignKeyColumn(() => ConnectionTable, { onUpdate: 'CASCADE', onDelete: 'SET NULL', nullable: true, index: false })
  connectionId!: string | null;

  @Column()
  siteCode!: string;

  @Column()
  trigger!: SpeedTestTrigger;

  @Column({ type: 'integer' })
  connections!: number;

  @Column({ nullable: true })
  hostApp!: string | null;

  @Column({ nullable: true })
  hostVersion!: string | null;

  @Column({ nullable: true })
  sdkVersion!: string | null;

  @Column({ nullable: true })
  os!: string | null;

  @Column({ nullable: true })
  ipAddress!: string | null;

  @Column({ type: 'jsonb' })
  upload!: SpeedTestMeasurement;

  @Column({ type: 'jsonb', nullable: true })
  download!: SpeedTestMeasurement | null;

  @Column({ type: 'timestamp with time zone' })
  createdAt!: Date;
}
