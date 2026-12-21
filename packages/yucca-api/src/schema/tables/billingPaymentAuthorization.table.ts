import { Column, ForeignKeyColumn, type Generated, Table } from '@immich/sql-tools';
import { BillingCheckoutTable } from './billingCheckout.table.js';
import { BillingSubscriptionTable } from './billingSubscription.table.js';
import { UserTable } from './user.table.js';

@Table({ name: 'billingPaymentAuthorizations' })
export class BillingPaymentAuthorizationTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => BillingCheckoutTable, {
    onDelete: 'CASCADE',
    onUpdate: 'CASCADE',
    unique: true,
    index: false,
  })
  billingCheckoutId!: string;

  @ForeignKeyColumn(() => BillingSubscriptionTable, {
    onDelete: 'RESTRICT',
    onUpdate: 'CASCADE',
    unique: true,
    index: false,
    nullable: true,
  })
  billingSubscriptionId!: string | null;

  @ForeignKeyColumn(() => UserTable, { onDelete: 'SET NULL', onUpdate: 'CASCADE', nullable: true, index: true })
  userId!: string | null;

  @Column()
  selectedCountry!: string;

  @Column({ nullable: true })
  billingCountry!: string | null;

  @Column()
  authorizationVersion!: string;

  @Column()
  termsVersion!: string;

  @Column()
  disclosure!: string;

  @Column()
  authorizationText!: string;

  @Column({ type: 'timestamp with time zone' })
  acceptedAt!: Date;

  @Column({ type: 'timestamp with time zone', nullable: true })
  completedAt!: Date | null;

  @Column({ nullable: true })
  providerPaymentMethodId!: string | null;

  @Column({ nullable: true })
  providerSetupIntentId!: string | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  revokedAt!: Date | null;

  @Column({ nullable: true })
  revocationReason!: string | null;
}
