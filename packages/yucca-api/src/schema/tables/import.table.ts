import { Column, ForeignKeyColumn, type Generated, Index, Table, Unique } from '@immich/sql-tools';
import { UserTable } from './user.table.js';

export type ImportObject = { key: string; size: number; etag: string };
export type Candidate = {
  id: string;
  prefix: string;
  bytes: number;
  snapshots: number;
  count: number;
  digest: string;
  reason: string;
};
export type ImportQuote = {
  id: string;
  selection: string[];
  amount: number;
  currency: string;
  rate: string;
  expires: number;
  cluster: string;
  site: string;
};
export type JobState =
  | 'queued'
  | 'preparing'
  | 'copying'
  | 'verifying'
  | 'paused'
  | 'billing'
  | 'access'
  | 'cleanup'
  | 'ready'
  | 'cancelled'
  | 'failed';
export const terminal: JobState[] = ['ready', 'cancelled', 'failed'];
@Table({ name: 'importScans' })
export class ImportScanTable {
  @Column({ primary: true, type: 'uuid' }) id!: string;
  @ForeignKeyColumn(() => UserTable, { onUpdate: 'CASCADE', onDelete: 'RESTRICT', index: true }) userId!: string;
  @Column() provider!: string;
  @Column() region!: string;
  @Column() bucket!: string;
  @Column({ type: 'text' }) prefix!: string;
  @Column({ type: 'text', nullable: true }) sealed!: string | null;
  @Column() state!: 'pending' | 'scanning' | 'complete' | 'submitted' | 'expired' | 'error';
  @Column({ nullable: true }) reason!: string | null;
  @Column({ type: 'jsonb' }) results!: { items: Candidate[]; partial: boolean };
  @Column({ type: 'jsonb', nullable: true }) quote!: ImportQuote | null;
  @Column({ type: 'timestamp with time zone', default: () => 'now()' }) createdAt!: Generated<Date>;
  @Column({ type: 'timestamp with time zone' }) expiresAt!: Date;
}
@Table({ name: 'importChunks' })
@Unique({ columns: ['candidateId', 'part'] })
export class ImportChunkTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' }) id!: Generated<string>;
  @ForeignKeyColumn(() => ImportScanTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', index: true }) scanId!: string;
  @Column({ type: 'uuid' }) candidateId!: string;
  @Column({ type: 'integer' }) part!: number;
  @Column({ type: 'jsonb' }) manifest!: { items: ImportObject[] };
}
@Table({ name: 'importJobs' })
@Index({ columns: ['state', 'updatedAt'] })
@Unique({ columns: ['scanId', 'candidateId'] })
export class ImportJobTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' }) id!: Generated<string>;
  @ForeignKeyColumn(() => ImportScanTable, { onUpdate: 'CASCADE', onDelete: 'RESTRICT', index: true }) scanId!: string;
  @Column({ type: 'uuid' }) candidateId!: string;
  @Column() name!: string;
  @Column() state!: JobState;
  @Column({ nullable: true }) reason!: string | null;
  @Column({ type: 'integer', default: 0 }) cursor!: Generated<number>;
  @Column({ type: 'bigint', default: 0 }) transferred!: Generated<number>;
  @Column({ type: 'integer', default: 0 }) attempts!: Generated<number>;
  @Column({ type: 'boolean', default: false }) provisioned!: Generated<boolean>;
  @Column({ nullable: true }) node!: string | null;
  @Column({ type: 'uuid', nullable: true }) lease!: string | null;
  @Column({ type: 'timestamp with time zone', nullable: true }) leaseUntil!: Date | null;
  @Column({ type: 'timestamp with time zone', default: () => 'now()' }) updatedAt!: Generated<Date>;
  @Column({ type: 'timestamp with time zone', default: () => 'now()' }) progressAt!: Generated<Date>;
  @Column({ type: 'timestamp with time zone', nullable: true }) notifiedAt!: Date | null;
}

export type ImportAction = 'limit' | 'pause' | 'resume' | 'cancel' | 'drain' | 'open' | 'stop' | 'clear';
@Table({ name: 'importActions' })
@Index({ columns: ['userId', 'createdAt'] })
@Index({ columns: ['action', 'createdAt'] })
export class ImportActionTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' }) id!: Generated<string>;
  @ForeignKeyColumn(() => UserTable, { onUpdate: 'CASCADE', onDelete: 'SET NULL', nullable: true }) userId!:
    string | null;
  @Column({ type: 'uuid', nullable: true }) jobId!: string | null;
  @Column() action!: ImportAction;
  @Column({ type: 'integer', nullable: true }) limitTB!: number | null;
  @Column() staffSub!: string;
  @Column() reason!: string;
  @Column({ type: 'timestamp with time zone', default: () => 'clock_timestamp()' }) createdAt!: Generated<Date>;
}
@Table({ name: 'importHeartbeats' })
export class ImportHeartbeatTable {
  @Column({ primary: true }) node!: string;
  @Column() cluster!: string;
  @Column({ type: 'boolean' }) drained!: boolean;
  @Column({ type: 'timestamp with time zone' }) seenAt!: Date;
}
