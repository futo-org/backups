import { Column, ForeignKeyColumn, type Generated, Table, Unique } from '@immich/sql-tools';
import { BillingSubscriptionTable } from './billingSubscription.table.js';

@Table({ name: 'billingUsageRecords' })
@Unique({ columns: ['billingSubscriptionId', 'day'] })
export class BillingUsageRecordTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => BillingSubscriptionTable, { onUpdate: 'CASCADE', onDelete: 'RESTRICT' })
  billingSubscriptionId!: string;

  @Column({ type: 'timestamp with time zone' })
  day!: Date;

  @Column({ type: 'uuid', array: true })
  userIds!: string[];

  @Column({ type: 'bigint' })
  billableBytes!: number;

  @Column({ type: 'boolean', default: false })
  entitled!: Generated<boolean>;

  @Column({ type: 'bigint' })
  megabyteMonths!: number;

  @Column({ type: 'bigint', nullable: true })
  creditFunded!: number | null;

  @Column({ type: 'bigint', nullable: true })
  creditRequired!: number | null;

  @Column()
  unitAmountDecimal!: string;

  @Column()
  currency!: string;

  @Column({ type: 'timestamp with time zone', nullable: true })
  reportedAt!: Date | null;

  @Column({ type: 'integer', default: 0 })
  reportAttempts!: Generated<number>;

  @Column({ type: 'text', nullable: true })
  lastReportError!: string | null;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;
}
