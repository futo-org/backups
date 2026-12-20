import type { StorageGrantTemplate } from '@common/server';
import { Check, Column, ForeignKeyColumn, type Generated, Table, Unique } from '@immich/sql-tools';
import { BillingEntitlementTable } from './billingEntitlement.table.js';
import { StorageCreditTable } from './storageCredit.table.js';
import { StorageOfferTable } from './storageOffer.table.js';
import { UserTable } from './user.table.js';

@Table({ name: 'storageOfferClaims' })
@Check({ name: 'storageOfferClaims_reward_check', expression: '"creditId" IS NULL OR "entitlementId" IS NULL' })
@Unique({ columns: ['offerId', 'discordUserId'] })
@Unique({ columns: ['offerId', 'userId'] })
export class StorageOfferClaimTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => BillingEntitlementTable, {
    unique: true,
    nullable: true,
    onUpdate: 'CASCADE',
    onDelete: 'SET NULL',
    index: false,
  })
  entitlementId!: string | null;

  @ForeignKeyColumn(() => StorageCreditTable, {
    onUpdate: 'CASCADE',
    onDelete: 'SET NULL',
    unique: true,
    index: false,
    nullable: true,
  })
  creditId!: string | null;

  @ForeignKeyColumn(() => StorageOfferTable, { onUpdate: 'CASCADE', onDelete: 'RESTRICT', index: false })
  offerId!: string;

  @ForeignKeyColumn(() => UserTable, { onUpdate: 'CASCADE', onDelete: 'SET NULL', nullable: true, index: true })
  userId!: string | null;

  @Column()
  discordUserId!: string;

  @Column({ type: 'timestamp with time zone' })
  claimedAt!: Date;

  @Column({ type: 'timestamp with time zone', nullable: true, index: true })
  emailDueAt!: Date | null;

  @Column({ nullable: true })
  emailTemplate!: StorageGrantTemplate | null;

  @Column({ type: 'integer', default: 0 })
  emailAttempts!: Generated<number>;
}
