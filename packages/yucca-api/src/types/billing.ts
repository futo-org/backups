import type { Insertable, Selectable } from 'kysely';
import type { BillingSubscriptionTable } from 'src/schema/tables/billingSubscription.table.js';
import type { BillingUsageRecordTable } from 'src/schema/tables/billingUsageRecord.table.js';

export type BillingSubscription = Selectable<BillingSubscriptionTable>;

export type BillingSubscriptionState = Omit<
  Insertable<BillingSubscriptionTable>,
  'id' | 'billingCustomerId' | 'createdAt'
>;

export type UsageRecord = Omit<Selectable<BillingUsageRecordTable>, 'day'> & { day: string };

export type CheckoutRequestContext = {
  ipAddress: string | null;
};
