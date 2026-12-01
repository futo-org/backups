import { Injectable } from '@nestjs/common';
import { Insertable, Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { randomUUID } from 'node:crypto';
import { AudienceMember } from 'src/repositories/emailAudience.repository.js';
import { DB } from 'src/schema/index.js';
import { EmailCampaignTable } from 'src/schema/tables/emailCampaign.table.js';
import { EmailCampaignRecipientStatus } from 'src/schema/tables/emailCampaignRecipient.table.js';
import { toCursorPage } from 'src/utils/pagination.js';

const INSERT_CHUNK = 1000;

export interface PendingRecipient {
  id: string;
  email: string;
  name: string;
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
      ])
      .groupBy('emailCampaigns.id');
  }

  create(campaign: Insertable<EmailCampaignTable>, recipients: AudienceMember[]) {
    return this.db.transaction().execute(async (tx) => {
      const { id } = await tx.insertInto('emailCampaigns').values(campaign).returning('id').executeTakeFirstOrThrow();
      for (let offset = 0; offset < recipients.length; offset += INSERT_CHUNK) {
        await tx
          .insertInto('emailCampaignRecipients')
          .values(
            recipients.slice(offset, offset + INSERT_CHUNK).map((recipient) => ({ campaignId: id, ...recipient })),
          )
          .execute();
      }
      return id;
    });
  }

  get(id: string) {
    return this.withCounts().where('emailCampaigns.id', '=', id).executeTakeFirst();
  }

  async list({ cursor, limit }: { cursor?: string; limit: number }) {
    const rows = await this.withCounts()
      .orderBy('emailCampaigns.createdAt', 'desc')
      .orderBy('emailCampaigns.id', 'desc')
      .limit(limit + 1)
      .$if(cursor !== undefined, (qb) =>
        qb.where(
          sql<boolean>`("emailCampaigns"."createdAt", "emailCampaigns"."id") < (select "createdAt", "id" from "emailCampaigns" where "id" = ${cursor!})`,
        ),
      )
      .execute();

    return toCursorPage(rows, limit);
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

    return toCursorPage(rows, limit);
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

  nextBatch(campaignId: string, limit: number): Promise<{ key: string; recipients: PendingRecipient[] } | null> {
    return this.db.transaction().execute(async (tx) => {
      const pending = () =>
        tx
          .selectFrom('emailCampaignRecipients')
          .select(['id', 'email', 'name', 'batchKey'])
          .where('campaignId', '=', campaignId)
          .where('status', '=', 'pending')
          .orderBy('email', 'asc');

      const unfinished = await pending().where('batchKey', 'is not', null).limit(1).executeTakeFirst();
      if (unfinished?.batchKey) {
        const recipients = await pending().where('batchKey', '=', unfinished.batchKey).execute();
        return { key: unfinished.batchKey, recipients };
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
  ) {
    return this.db.transaction().execute(async (tx) => {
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
