import { Column, ForeignKeyColumn, type Generated, Table, Unique } from '@immich/sql-tools';
import type { BillingProviderName, BillingRoute } from 'src/schema/enum.js';
import { BillingCustomerTable } from './billingCustomer.table.js';

@Table({ name: 'billingCheckouts' })
@Unique({ columns: ['provider', 'providerCheckoutId'] })
export class BillingCheckoutTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => BillingCustomerTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', index: true })
  billingCustomerId!: string;

  @Column()
  provider!: BillingProviderName;

  @Column()
  providerCheckoutId!: string;

  @Column()
  route!: BillingRoute;

  @Column({ type: 'timestamp with time zone' })
  expiresAt!: Date;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;
}
