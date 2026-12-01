import { Column, ForeignKeyColumn, type Generated, Table } from '@immich/sql-tools';
import { BillingAccountTable } from './billingAccount.table.js';
import { UserTable } from './user.table.js';

@Table({ name: 'billingAccountMembers' })
export class BillingAccountMemberTable {
  @ForeignKeyColumn(() => UserTable, { primary: true, onUpdate: 'CASCADE', onDelete: 'CASCADE' })
  userId!: string;

  @ForeignKeyColumn(() => BillingAccountTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', index: true })
  billingAccountId!: string;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  joinedAt!: Generated<Date>;
}
