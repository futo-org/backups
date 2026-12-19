import { Check, Column, ForeignKeyColumn, type Generated, Table } from '@immich/sql-tools';
import { UserTable } from './user.table.js';

@Table({ name: 'billingEntitlements' })
@Check({ name: 'billingEntitlements_target_check', expression: '("userId" IS NULL) <> ("domain" IS NULL)' })
@Check({
  name: 'billingEntitlements_quota_check',
  expression: '"freeGigabytes" IS NULL OR ("userId" IS NOT NULL AND "freeGigabytes" BETWEEN 1 AND 9007199)',
})
@Check({ name: 'billingEntitlements_minimum_check', expression: 'NOT "keepMinimum" OR "requiresSubscription"' })
export class BillingEntitlementTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => UserTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', nullable: true, index: true })
  userId!: string | null;

  @Column({ nullable: true, index: true })
  domain!: string | null;

  @Column({ type: 'integer', nullable: true })
  freeGigabytes!: number | null;

  @Column({ type: 'boolean', default: false })
  requiresSubscription!: Generated<boolean>;

  @Column({ type: 'boolean', default: false })
  keepMinimum!: Generated<boolean>;

  @Column({ type: 'timestamp with time zone', nullable: true })
  endsAt!: Date | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  revokedAt!: Date | null;

  @Column({ nullable: true })
  revokedBy!: string | null;

  @Column()
  reason!: string;

  @Column()
  createdBy!: string;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;
}
