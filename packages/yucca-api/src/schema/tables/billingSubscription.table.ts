import { Column, ForeignKeyColumn, type Generated, Index, Table, Unique } from '@immich/sql-tools';
import type { BillingInactiveReason, BillingProviderName, BillingRoute, BillingStatus } from 'src/schema/enum.js';
import { BillingCustomerTable } from './billingCustomer.table.js';

@Table({ name: 'billingSubscriptions' })
@Unique({ columns: ['provider', 'providerSubscriptionId'] })
@Index({
  name: 'billingSubscriptions_one_open_per_customer',
  columns: ['billingCustomerId'],
  unique: true,
  where: `"endedAt" IS NULL`,
})
export class BillingSubscriptionTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => BillingCustomerTable, { onUpdate: 'CASCADE', onDelete: 'RESTRICT', index: true })
  billingCustomerId!: string;

  @Column()
  provider!: BillingProviderName;

  @Column()
  providerSubscriptionId!: string;

  @Column()
  providerPriceId!: string;

  @Column()
  route!: BillingRoute;

  @Column()
  status!: BillingStatus;

  @Column()
  currency!: string;

  @Column({ type: 'timestamp with time zone' })
  startedAt!: Date;

  @Column({ type: 'timestamp with time zone' })
  currentPeriodStart!: Date;

  @Column({ type: 'timestamp with time zone' })
  currentPeriodEnd!: Date;

  @Column({ type: 'timestamp with time zone', nullable: true })
  billingCycleAnchor!: Date | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  cancelAt!: Date | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  endedAt!: Date | null;

  @Column({ nullable: true })
  inactiveReason!: BillingInactiveReason | null;

  @Column({ nullable: true })
  billingCountry!: string | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  paymentFailedAt!: Date | null;

  @Column({ type: 'timestamp with time zone' })
  syncedAt!: Date;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;
}
