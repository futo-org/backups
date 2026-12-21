import { Check, Column, ForeignKeyColumn, type Generated, Table, Unique } from '@immich/sql-tools';
import { BillingUsageRecordTable } from './billingUsageRecord.table.js';
import { UserTable } from './user.table.js';

@Table({ name: 'storageCredits' })
@Unique({ columns: ['source', 'reference'] })
@Check({ name: 'storageCredits_amount_check', expression: '"megabyteMonths" > 0' })
export class StorageCreditTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => UserTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', index: true })
  userId!: string;

  @Column()
  source!: 'staff' | 'offer' | 'purchase';

  @Column()
  reference!: string;

  @Column({ type: 'bigint' })
  megabyteMonths!: number;

  @Column()
  reason!: string;

  @Column()
  createdBy!: string;

  @Column({ type: 'timestamp with time zone' })
  createdAt!: Date;

  @Column({ type: 'timestamp with time zone', nullable: true })
  endsAt!: Date | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  revokedAt!: Date | null;

  @Column({ nullable: true })
  revokedBy!: string | null;
}

@Table({ name: 'storageCreditDays' })
@Unique({ columns: ['userId', 'day'] })
export class StorageCreditDayTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => UserTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', index: false })
  userId!: string;

  @ForeignKeyColumn(() => BillingUsageRecordTable, {
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
    unique: true,
    index: false,
    nullable: true,
  })
  usageRecordId!: string | null;

  @Column({ type: 'timestamp with time zone' })
  day!: Date;

  @Column({ type: 'uuid', array: true })
  userIds!: string[];

  @Column({ type: 'timestamp with time zone' })
  periodStart!: Date;

  @Column({ type: 'timestamp with time zone' })
  periodEnd!: Date;

  @Column({ type: 'integer' })
  anchorDay!: number;

  @Column({ type: 'bigint' })
  byteDays!: string;

  @Column({ type: 'bigint' })
  required!: number;

  @Column({ type: 'bigint' })
  funded!: number;
}

@Table({ name: 'storageCreditDebits' })
@Unique({ columns: ['creditId', 'dayId'] })
@Check({ name: 'storageCreditDebits_amount_check', expression: '"megabyteMonths" > 0' })
export class StorageCreditDebitTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => StorageCreditTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', index: false })
  creditId!: string;

  @ForeignKeyColumn(() => StorageCreditDayTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', index: true })
  dayId!: string;

  @Column({ type: 'bigint' })
  megabyteMonths!: number;
}
