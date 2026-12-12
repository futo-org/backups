import { Column, ForeignKeyColumn, type Generated, Table } from '@immich/sql-tools';
import type { BillingStatus } from 'src/schema/enum.js';
import { BillingSubscriptionTable } from './billingSubscription.table.js';

@Table({ name: 'billingStatusChanges' })
export class BillingStatusChangeTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => BillingSubscriptionTable, { onUpdate: 'CASCADE', onDelete: 'RESTRICT', index: true })
  billingSubscriptionId!: string;

  @Column({ nullable: true })
  fromStatus!: BillingStatus | null;

  @Column()
  toStatus!: BillingStatus;

  @Column()
  reason!: string;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  changedAt!: Generated<Date>;
}
