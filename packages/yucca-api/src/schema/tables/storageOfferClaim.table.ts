import { Column, ForeignKeyColumn, Table, Unique } from '@immich/sql-tools';
import { BillingEntitlementTable } from './billingEntitlement.table.js';
import { StorageOfferTable } from './storageOffer.table.js';
import { UserTable } from './user.table.js';

@Table({ name: 'storageOfferClaims' })
@Unique({ columns: ['offerId', 'discordUserId'] })
@Unique({ columns: ['offerId', 'userId'] })
export class StorageOfferClaimTable {
  @ForeignKeyColumn(() => BillingEntitlementTable, { primary: true, onUpdate: 'CASCADE', onDelete: 'CASCADE' })
  entitlementId!: string;

  @ForeignKeyColumn(() => StorageOfferTable, { onUpdate: 'CASCADE', onDelete: 'RESTRICT', index: false })
  offerId!: string;

  @ForeignKeyColumn(() => UserTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', index: true })
  userId!: string;

  @Column()
  discordUserId!: string;
}
