import { Column, ForeignKeyColumn, type Generated, Table } from '@immich/sql-tools';
import type { BillingEvidenceSource } from 'src/schema/enum.js';
import { BillingCustomerTable } from './billingCustomer.table.js';

@Table({ name: 'billingTaxEvidence' })
export class BillingTaxEvidenceTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => BillingCustomerTable, { onUpdate: 'CASCADE', onDelete: 'RESTRICT', index: true })
  billingCustomerId!: string;

  @Column()
  source!: BillingEvidenceSource;

  @Column()
  billingCountry!: string;

  @Column({ nullable: true })
  billingPostcode!: string | null;

  @Column({ nullable: true })
  ipAddress!: string | null;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  collectedAt!: Generated<Date>;
}
