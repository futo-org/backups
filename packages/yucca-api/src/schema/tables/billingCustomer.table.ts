import { Column, ForeignKeyColumn, type Generated, Table, Unique } from '@immich/sql-tools';
import type { BillingProviderName } from 'src/schema/enum.js';
import { UserTable } from './user.table.js';

@Table({ name: 'billingCustomers' })
@Unique({ columns: ['provider', 'providerCustomerId'] })
export class BillingCustomerTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => UserTable, {
    onUpdate: 'CASCADE',
    onDelete: 'SET NULL',
    nullable: true,
    unique: true,
    index: false,
  })
  userId!: string | null;

  @Column()
  provider!: BillingProviderName;

  @Column()
  providerCustomerId!: string;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;

  @Column({ nullable: true })
  confirmedIp!: string | null;

  @Column({ type: 'timestamp with time zone', nullable: true, index: true })
  confirmedIpAt!: Date | null;
}
