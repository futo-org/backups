import type { StorageGrantTemplate } from '@common/server';
import { Check, Column, type Generated, Table } from '@immich/sql-tools';

export type StorageOfferEdit = {
  isCredit?: boolean;
  creditExpiresAt?: string | null;
  changedBy: string;
  changedAt: string;
  upgraded: number;
  changedFields: string[];
  name: string;
  freeGigabytes: number;
  requiresSubscription: boolean;
  keepMinimum: boolean;
  endsAt: string | null;
};

@Table({ name: 'storageOffers' })
@Check({
  name: 'storageOffers_credit_check',
  expression:
    '("isCredit" AND NOT "requiresSubscription" AND NOT "keepMinimum") OR (NOT "isCredit" AND "creditExpiresAt" IS NULL)',
})
@Check({ name: 'storageOffers_quota_check', expression: '"freeGigabytes" BETWEEN 1 AND 9007199' })
@Check({ name: 'storageOffers_minimum_check', expression: 'NOT "keepMinimum" OR "requiresSubscription"' })
@Check({
  name: 'storageOffers_audience_check',
  expression: 'cardinality("roleIds") + cardinality("discordUserIds") > 0',
})
export class StorageOfferTable {
  @Column({ type: 'jsonb', nullable: true })
  editHistory!: { entries: StorageOfferEdit[] } | null;

  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @Column({ type: 'boolean', default: false })
  isCredit!: Generated<boolean>;

  @Column({ type: 'timestamp with time zone', nullable: true })
  creditExpiresAt!: Date | null;

  @Column()
  name!: string;

  @Column({ array: true })
  roleIds!: string[];

  @Column({ array: true })
  discordUserIds!: string[];

  @Column({ type: 'integer' })
  freeGigabytes!: number;

  @Column({ type: 'boolean' })
  requiresSubscription!: boolean;

  @Column({ type: 'boolean' })
  keepMinimum!: boolean;

  @Column({ type: 'timestamp with time zone', nullable: true })
  endsAt!: Date | null;

  @Column({ nullable: true })
  emailTemplate!: StorageGrantTemplate | null;

  @Column()
  createdBy!: string;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;

  @Column({ type: 'timestamp with time zone', nullable: true })
  closedAt!: Date | null;

  @Column({ nullable: true })
  closedBy!: string | null;
}
