import { Column, ForeignKeyColumn, type Generated, Table } from '@immich/sql-tools';
import { BillingAccountTable } from './billingAccount.table.js';
import { UserTable } from './user.table.js';

@Table({ name: 'billingAccountInvites' })
export class BillingAccountInviteTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => BillingAccountTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', index: true })
  billingAccountId!: string;

  @Column()
  email!: string;

  @Column({ unique: true })
  tokenHash!: string;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;

  @Column({ type: 'timestamp with time zone' })
  expiresAt!: Date;

  @Column({ type: 'timestamp with time zone', nullable: true })
  emailSentAt!: Date | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  acceptedAt!: Date | null;

  @ForeignKeyColumn(() => UserTable, { onUpdate: 'CASCADE', onDelete: 'SET NULL', nullable: true, index: false })
  acceptedByUserId!: string | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  revokedAt!: Date | null;
}
