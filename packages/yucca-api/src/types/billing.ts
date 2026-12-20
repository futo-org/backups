import type { Insertable, Selectable } from 'kysely';
import type { BillingStatus } from 'src/schema/enum.js';
import type { BillingSubscriptionTable } from 'src/schema/tables/billingSubscription.table.js';
import type { BillingUsageRecordTable } from 'src/schema/tables/billingUsageRecord.table.js';

export type BillingSubscription = Selectable<BillingSubscriptionTable>;

export type BillingSubscriptionState = Omit<
  Insertable<BillingSubscriptionTable>,
  'id' | 'billingCustomerId' | 'createdAt'
>;

export type BillingSubscriptionWithCustomer = BillingSubscription & {
  userId: string | null;
  providerCustomerId: string;
};

export type BillingSubscriptionToRecord = BillingSubscriptionWithCustomer & {
  lastRecordedDay: string | null;
  statusChanges: { toStatus: BillingStatus; fromStatus: BillingStatus | null; changedAt: Date }[];
};

export type RepositoryReading = {
  repositoryId: string;
  connectionId: string;
  connectionType: string;
  sizeBytes: number;
  objectCount: number;
  timestamp: Date;
};

export type UsageRecord = Omit<Selectable<BillingUsageRecordTable>, 'day' | 'creditFunded' | 'creditRequired'> & {
  day: string;
  funded?: number;
  required?: number;
};

export type UnreportedUsage = UsageRecord & {
  providerCustomerId: string;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  cancelAt: Date | null;
  endedAt: Date | null;
};

export type StatementPeriod = {
  periodStart: Date;
  periodEnd: Date;
  status: string;
  total: number;
};

export type CarriedOver = {
  megabyteMonths: number;
  chargedMegabyteMonths: number;
  periods: number;
  unitAmountDecimal?: string;
};
