import { Column, ForeignKeyColumn, type Generated, Table, Unique } from '@immich/sql-tools';
import type { BillingProviderName } from 'src/schema/enum.js';
import { BillingSubscriptionTable } from './billingSubscription.table.js';

@Table({ name: 'billingStatements' })
@Unique({ columns: ['provider', 'providerInvoiceId'] })
export class BillingStatementTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => BillingSubscriptionTable, { onUpdate: 'CASCADE', onDelete: 'RESTRICT', index: true })
  billingSubscriptionId!: string;

  @Column()
  provider!: BillingProviderName;

  @Column()
  providerInvoiceId!: string;

  @Column()
  status!: string;

  @Column({ type: 'timestamp with time zone' })
  periodStart!: Date;

  @Column({ type: 'timestamp with time zone' })
  periodEnd!: Date;

  @Column({ type: 'bigint' })
  megabyteMonths!: number;

  @Column({ type: 'bigint' })
  subtotal!: number;

  @Column({ type: 'bigint' })
  tax!: number;

  @Column({ type: 'bigint' })
  total!: number;

  @Column()
  currency!: string;

  @Column({ type: 'text', nullable: true })
  documentUrl!: string | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  paidAt!: Date | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  paidAtCheckedAt!: Date | null;

  @Column({ type: 'timestamp with time zone' })
  syncedAt!: Date;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;
}
