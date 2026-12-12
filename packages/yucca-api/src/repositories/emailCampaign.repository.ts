import { Injectable } from '@nestjs/common';
import { Insertable, Kysely, sql, Transaction, Updateable } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { randomUUID } from 'node:crypto';
import { Recipient } from 'src/repositories/emailAudience.repository.js';
import { DB } from 'src/schema/index.js';
import { EmailCampaignStage, EmailCampaignTable } from 'src/schema/tables/emailCampaign.table.js';
import { EmailCampaignRecipientStatus } from 'src/schema/tables/emailCampaignRecipient.table.js';
import { EmailSuppressionReason } from 'src/schema/tables/emailSuppression.table.js';
import { toCursorPage } from 'src/utils/pagination.js';

const INSERT_CHUNK = 1000;

const insertRecipients = async (tx: Transaction<DB>, campaignId: string, recipients: Recipient[]) => {
  for (let offset = 0; offset < recipients.length; offset += INSERT_CHUNK) {
    await tx
      .insertInto('emailCampaignRecipients')
      .values(recipients.slice(offset, offset + INSERT_CHUNK).map((recipient) => ({ campaignId, ...recipient })))
      .execute();
  }
};

export interface PendingRecipient {
  id: string;
  email: string;
  name: string;
  inviteCode: string | null;
}

const countByStatus = (status: EmailCampaignRecipientStatus) =>
  sql<number>`count("emailCampaignRecipients"."id") filter (where "emailCampaignRecipients"."status" = ${status})::int`;

@Injectable()
export class EmailCampaignRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  private withCounts() {
    return this.db
      .selectFrom('emailCampaigns')
      .leftJoin('emailCampaignRecipients', 'emailCampaignRecipients.campaignId', 'emailCampaigns.id')
      .selectAll('emailCampaigns')
      .select([
        sql<boolean>`coalesce("emailCampaigns"."leaseExpiresAt" > now(), false)`.as('leased'),
        countByStatus('pending').as('pendingCount'),
        countByStatus('sent').as('sentCount'),
        countByStatus('failed').as('failedCount'),
        countByStatus('suppressed').as('suppressedCount'),
      ])
      .groupBy('emailCampaigns.id');
  }

  create(campaign: Insertable<EmailCampaignTable>, recipients: Recipient[]) {
    return this.db.transaction().execute(async (tx) => {
      const { id } = await tx.insertInto('emailCampaigns').values(campaign).returning('id').executeTakeFirstOrThrow();
      await insertRecipients(tx, id, recipients);
      return id;
    });
  }

  async updateDraft(id: string, draft: Updateable<EmailCampaignTable>): Promise<boolean> {
    const row = await this.db
      .updateTable('emailCampaigns')
      .set((eb) => ({ ...draft, updatedAt: new Date(), revision: eb('revision', '+', 1) }))
      .where('id', '=', id)
      .where('stage', '=', 'draft')
      .returning('id')
      .executeTakeFirst();
    return row !== undefined;
  }

  finalizeDraft(
    id: string,
    recipients: Recipient[],
    next: { stage: 'scheduled' | 'dispatched'; scheduledAt: Date | null; revision: number },
  ): Promise<boolean> {
    return this.db.transaction().execute(async (tx) => {
      const row = await tx
        .updateTable('emailCampaigns')
        .set({
          stage: next.stage,
          scheduledAt: next.scheduledAt,
          startedAt: next.stage === 'dispatched' ? new Date() : null,
          recipientCount: recipients.length,
          updatedAt: new Date(),
        })
        .where('id', '=', id)
        .where('stage', '=', 'draft')
        .where('revision', '=', next.revision)
        .returning('id')
        .executeTakeFirst();
      if (!row) {
        return false;
      }
      await insertRecipients(tx, id, recipients);
      return true;
    });
  }

  unschedule(id: string): Promise<boolean> {
    return this.db.transaction().execute(async (tx) => {
      const row = await tx
        .updateTable('emailCampaigns')
        .set({ stage: 'draft', scheduledAt: null, recipientCount: 0, updatedAt: new Date() })
        .where('id', '=', id)
        .where('stage', '=', 'scheduled')
        .where((eb) => eb.or([eb('leaseExpiresAt', 'is', null), eb('leaseExpiresAt', '<', sql<Date>`now()`)]))
        .returning('id')
        .executeTakeFirst();
      if (!row) {
        return false;
      }
      await tx.deleteFrom('emailCampaignRecipients').where('campaignId', '=', id).execute();
      return true;
    });
  }

  async deleteUnsent(id: string): Promise<boolean> {
    const result = await this.db
      .deleteFrom('emailCampaigns')
      .where('id', '=', id)
      .where('stage', 'in', ['draft', 'scheduled'])
      .where((eb) => eb.or([eb('leaseExpiresAt', 'is', null), eb('leaseExpiresAt', '<', sql<Date>`now()`)]))
      .executeTakeFirst();
    return result.numDeletedRows > 0n;
  }

  async dueScheduled(limit: number): Promise<string[]> {
    const rows = await this.db
      .selectFrom('emailCampaigns')
      .select('id')
      .where('stage', '=', 'scheduled')
      .where('scheduledAt', '<=', sql<Date>`now()`)
      .orderBy('scheduledAt', 'asc')
      .limit(limit)
      .execute();
    return rows.map((row) => row.id);
  }

  async markDispatched(id: string): Promise<boolean> {
    const row = await this.db
      .updateTable('emailCampaigns')
      .set({ stage: 'dispatched', startedAt: new Date(), updatedAt: new Date() })
      .where('id', '=', id)
      .where('stage', '=', 'scheduled')
      .where('scheduledAt', '<=', sql<Date>`now()`)
      .returning('id')
      .executeTakeFirst();
    return row !== undefined;
  }

  get(id: string) {
    return this.withCounts().where('emailCampaigns.id', '=', id).executeTakeFirst();
  }

  async list({ cursor, limit, stage }: { cursor?: string; limit: number; stage?: EmailCampaignStage }) {
    const rows = await this.withCounts()
      .$if(stage !== undefined, (qb) => qb.where('emailCampaigns.stage', '=', stage!))
      .orderBy('emailCampaigns.createdAt', 'desc')
      .orderBy('emailCampaigns.id', 'desc')
      .limit(limit + 1)
      .$if(cursor !== undefined, (qb) =>
        qb.where(
          sql<boolean>`("emailCampaigns"."createdAt", "emailCampaigns"."id") < (select "createdAt", "id" from "emailCampaigns" where "id" = ${cursor!})`,
        ),
      )
      .execute();

    return toCursorPage(rows, limit, (row) => row.id);
  }

  async listRecipients(
    campaignId: string,
    { cursor, limit, status }: { cursor?: string; limit: number; status?: EmailCampaignRecipientStatus },
  ) {
    const rows = await this.db
      .selectFrom('emailCampaignRecipients')
      .select(['id', 'email', 'name', 'userId', 'status', 'error', 'sentAt'])
      .where('campaignId', '=', campaignId)
      .$if(status !== undefined, (qb) => qb.where('status', '=', status!))
      .$if(cursor !== undefined, (qb) =>
        qb.where('email', '>', this.db.selectFrom('emailCampaignRecipients').select('email').where('id', '=', cursor!)),
      )
      .orderBy('email', 'asc')
      .limit(limit + 1)
      .execute();

    return toCursorPage(rows, limit, (row) => row.id);
  }

  async claim(campaignId: string, leaseSeconds: number): Promise<string | null> {
    const token = randomUUID();
    const row = await this.db
      .updateTable('emailCampaigns')
      .set({ leaseOwner: token, leaseExpiresAt: sql<Date>`now() + make_interval(secs => ${leaseSeconds})` })
      .where('id', '=', campaignId)
      .where((eb) => eb.or([eb('leaseExpiresAt', 'is', null), eb('leaseExpiresAt', '<', sql<Date>`now()`)]))
      .returning('id')
      .executeTakeFirst();
    return row ? token : null;
  }

  async renew(campaignId: string, owner: string, leaseSeconds: number): Promise<boolean> {
    const row = await this.db
      .updateTable('emailCampaigns')
      .set({ leaseExpiresAt: sql<Date>`now() + make_interval(secs => ${leaseSeconds})` })
      .where('id', '=', campaignId)
      .where('leaseOwner', '=', owner)
      .returning('id')
      .executeTakeFirst();
    return row !== undefined;
  }

  async release(campaignId: string, owner: string) {
    await this.db
      .updateTable('emailCampaigns')
      .set({ leaseOwner: null, leaseExpiresAt: null })
      .where('id', '=', campaignId)
      .where('leaseOwner', '=', owner)
      .execute();
  }

  nextBatch(
    campaignId: string,
    limit: number,
    suppressFor: EmailSuppressionReason[],
  ): Promise<{ key: string; recipients: PendingRecipient[] } | null> {
    return this.db.transaction().execute(async (tx) => {
      const pending = () =>
        tx
          .selectFrom('emailCampaignRecipients')
          .select(['id', 'email', 'name', 'inviteCode', 'batchKey'])
          .where('campaignId', '=', campaignId)
          .where('status', '=', 'pending')
          .orderBy('email', 'asc');

      const unfinished = await pending().where('batchKey', 'is not', null).limit(1).executeTakeFirst();
      if (unfinished?.batchKey) {
        const recipients = await pending().where('batchKey', '=', unfinished.batchKey).execute();
        return { key: unfinished.batchKey, recipients };
      }

      if (suppressFor.length > 0) {
        await tx
          .updateTable('emailCampaignRecipients')
          .set({ status: 'suppressed' })
          .where('campaignId', '=', campaignId)
          .where('status', '=', 'pending')
          .where('batchKey', 'is', null)
          .where(({ exists, selectFrom }) =>
            exists(
              selectFrom('emailSuppressions')
                .select('emailSuppressions.id')
                .where('emailSuppressions.email', '=', sql<string>`lower("emailCampaignRecipients"."email")`)
                .where('emailSuppressions.reason', 'in', suppressFor),
            ),
          )
          .execute();
      }

      const recipients = await pending().where('batchKey', 'is', null).limit(limit).execute();
      if (recipients.length === 0) {
        return null;
      }
      const key = randomUUID();
      await tx
        .updateTable('emailCampaignRecipients')
        .set({ batchKey: key })
        .where(
          'id',
          'in',
          recipients.map((recipient) => recipient.id),
        )
        .execute();
      return { key, recipients };
    });
  }

  recordOutcomes(
    sent: Array<{ id: string; providerMessageId: string }>,
    failed: Array<{ id: string; error: string; keepBatch: boolean }>,
    deliveredInviteCodes: string[] = [],
  ) {
    return this.db.transaction().execute(async (tx) => {
      if (deliveredInviteCodes.length > 0) {
        await tx
          .updateTable('userAllowlist')
          .set({ invited: true, inviteEmailSentAt: sql<Date>`coalesce("inviteEmailSentAt", now())` })
          .where('inviteCode', 'in', deliveredInviteCodes)
          .where('inviteUsed', '=', false)
          .execute();
      }
      for (const { id, providerMessageId } of sent) {
        await tx
          .updateTable('emailCampaignRecipients')
          .set({ status: 'sent', providerMessageId, error: null, sentAt: new Date() })
          .where('id', '=', id)
          .execute();
      }
      for (const { id, error, keepBatch } of failed) {
        await tx
          .updateTable('emailCampaignRecipients')
          .set({ status: 'failed', error, ...(keepBatch ? {} : { batchKey: null }) })
          .where('id', '=', id)
          .execute();
      }
    });
  }

  async requeueFailed(campaignId: string) {
    await this.db.transaction().execute(async (tx) => {
      await tx
        .updateTable('emailCampaignRecipients')
        .set({ status: 'pending' })
        .where('campaignId', '=', campaignId)
        .where('status', '=', 'failed')
        .execute();
      await tx.updateTable('emailCampaigns').set({ completedAt: null }).where('id', '=', campaignId).execute();
    });
  }

  async complete(campaignId: string) {
    await this.db.updateTable('emailCampaigns').set({ completedAt: new Date() }).where('id', '=', campaignId).execute();
  }
}
