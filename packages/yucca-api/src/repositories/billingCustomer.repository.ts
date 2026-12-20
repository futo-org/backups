import { Injectable } from '@nestjs/common';
import { Insertable, Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { IP_CONFIRMATION_MS } from 'src/constants.js';
import { inTransaction } from 'src/repositories/transaction.js';
import { BillingProviderName } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { BillingCheckoutTable } from 'src/schema/tables/billingCheckout.table.js';
import { BillingCustomerTable } from 'src/schema/tables/billingCustomer.table.js';
import type { BillingPaymentAuthorizationTable } from 'src/schema/tables/billingPaymentAuthorization.table.js';
import { BillingTaxEvidenceTable } from 'src/schema/tables/billingTaxEvidence.table.js';

@Injectable()
export class BillingCustomerRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  async createCustomer(customer: Insertable<BillingCustomerTable> & { userId: string }) {
    await this.db
      .insertInto('billingCustomers')
      .values(customer)
      .onConflict((oc) => oc.doNothing())
      .execute();
    await this.db
      .updateTable('billingCustomers')
      .set({ userId: customer.userId })
      .where('provider', '=', customer.provider)
      .where('providerCustomerId', '=', customer.providerCustomerId)
      .where('userId', 'is', null)
      .execute();

    return this.db
      .selectFrom('billingCustomers')
      .selectAll()
      .where('userId', '=', customer.userId)
      .executeTakeFirstOrThrow();
  }

  createCheckout(
    checkout: Insertable<BillingCheckoutTable>,
    authorization?: Omit<Insertable<BillingPaymentAuthorizationTable>, 'billingCheckoutId'>,
  ) {
    return inTransaction(this.db, async (db) => {
      const { id } = await db.insertInto('billingCheckouts').values(checkout).returning('id').executeTakeFirstOrThrow();
      if (authorization) {
        await db
          .insertInto('billingPaymentAuthorizations')
          .values({ ...authorization, billingCheckoutId: id })
          .execute();
      }
    });
  }

  createTaxEvidence(evidence: Insertable<BillingTaxEvidenceTable>[]) {
    return this.db.insertInto('billingTaxEvidence').values(evidence).execute();
  }

  getCustomer(id: string) {
    return this.db.selectFrom('billingCustomers').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  }

  getCustomerByUser(userId: string) {
    return this.db.selectFrom('billingCustomers').selectAll().where('userId', '=', userId).executeTakeFirst();
  }

  getOpenCheckouts(billingCustomerId: string) {
    return this.db
      .selectFrom('billingCheckouts')
      .selectAll()
      .where('billingCustomerId', '=', billingCustomerId)
      .where('expiresAt', '>', new Date())
      .execute();
  }

  getCustomerByProviderId(provider: BillingProviderName, providerCustomerId: string) {
    return this.db
      .selectFrom('billingCustomers')
      .selectAll()
      .where('provider', '=', provider)
      .where('providerCustomerId', '=', providerCustomerId)
      .executeTakeFirst();
  }

  async clearStaleConfirmedIps() {
    await this.db
      .updateTable('billingCustomers')
      .set({ confirmedIp: null, confirmedIpAt: null })
      .where('confirmedIpAt', '<=', new Date(Date.now() - IP_CONFIRMATION_MS))
      .execute();
  }

  markCheckoutClosed(id: string) {
    return this.db.updateTable('billingCheckouts').set({ expiresAt: new Date() }).where('id', '=', id).execute();
  }

  updateConfirmedIp(userId: string, confirmedIp: string | null) {
    return this.db
      .updateTable('billingCustomers')
      .set({ confirmedIp, confirmedIpAt: new Date() })
      .where('userId', '=', userId)
      .executeTakeFirst();
  }
}
