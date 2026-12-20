import { Column, ForeignKeyColumn, Table, Unique } from '@immich/sql-tools';
import { BillingEntitlementTable } from './billingEntitlement.table.js';
import { StorageOfferClaimTable } from './storageOfferClaim.table.js';

@Table({ name: 'storageOfferGrantHistory' })
@Unique({ columns: ['claimId', 'revision'] })
export class StorageOfferGrantHistoryTable {
  @ForeignKeyColumn(() => BillingEntitlementTable, {
    primary: true,
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
    index: false,
  })
  entitlementId!: string;

  @ForeignKeyColumn(() => StorageOfferClaimTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', index: false })
  claimId!: string;

  @Column({ type: 'integer' })
  revision!: number;
}
