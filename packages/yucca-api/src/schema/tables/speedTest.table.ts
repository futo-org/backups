import { Column, ForeignKeyColumn, type Generated, Index, Table } from '@immich/sql-tools';
import type { SpeedTestDirection, SpeedTestState, SpeedTestTrigger } from 'src/enum.js';
import { ConnectionTable } from './connection.table.js';
import { UserTable } from './user.table.js';

@Table({ name: 'speedTests' })
@Index({ columns: ['siteCode', 'direction', 'state'] })
export class SpeedTestTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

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

  @Column()
  direction!: SpeedTestDirection;

  @Column()
  state!: SpeedTestState;

  @Column({ type: 'timestamp with time zone' })
  createdAt!: Date;

  @Column({ type: 'timestamp with time zone' })
  queuedAt!: Date;

  @Column({ type: 'timestamp with time zone' })
  lastSeenAt!: Date;

  @Column({ type: 'timestamp with time zone', nullable: true })
  startedAt!: Date | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  expiresAt!: Date | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  measuredAt!: Date | null;
}
