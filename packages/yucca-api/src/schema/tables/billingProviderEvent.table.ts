import { Column, ForeignKeyColumn, type Generated, Table } from '@immich/sql-tools';
import type { BillingProviderName } from 'src/schema/enum.js';
import { BillingSubscriptionTable } from './billingSubscription.table.js';

@Table({ name: 'billingProviderEvents' })
export class BillingProviderEventTable {
  @Column({ primary: true })
  provider!: BillingProviderName;

  @Column({ primary: true })
  providerEventId!: string;

  @ForeignKeyColumn(() => BillingSubscriptionTable, {
    onUpdate: 'CASCADE',
    onDelete: 'SET NULL',
    nullable: true,
    index: true,
  })
  billingSubscriptionId!: string | null;

  @Column()
  type!: string;

  @Column({ type: 'timestamp with time zone' })
  occurredAt!: Date;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  receivedAt!: Generated<Date>;
}
