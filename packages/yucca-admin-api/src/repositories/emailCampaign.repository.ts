import { Injectable } from '@nestjs/common';
import { Insertable, Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { AudienceMember } from 'src/repositories/emailAudience.repository.js';
import { DB } from 'src/schema/index.js';
import { EmailCampaignTable } from 'src/schema/tables/emailCampaign.table.js';
import { EmailCampaignRecipientStatus } from 'src/schema/tables/emailCampaignRecipient.table.js';
import { toCursorPage } from 'src/utils/pagination.js';

const INSERT_CHUNK = 1000;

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

  nextPending(campaignId: string, limit: number) {
    return this.db
      .selectFrom('emailCampaignRecipients')
      .select(['id', 'email', 'name'])
      .where('campaignId', '=', campaignId)
      .where('status', '=', 'pending')
      .orderBy('email', 'asc')
      .limit(limit)
      .execute();
  }

  markSent(results: Array<{ id: string; providerMessageId: string }>) {
    return this.db.transaction().execute(async (tx) => {
      for (const { id, providerMessageId } of results) {
        await tx
          .updateTable('emailCampaignRecipients')
          .set({ status: 'sent', providerMessageId, error: null, sentAt: new Date() })
          .where('id', '=', id)
          .execute();
      }
    });
  }

  markFailed(results: Array<{ id: string; error: string }>) {
    return this.db.transaction().execute(async (tx) => {
      for (const { id, error } of results) {
        await tx.updateTable('emailCampaignRecipients').set({ status: 'failed', error }).where('id', '=', id).execute();
      }
    });
  }

  async requeueFailed(campaignId: string) {
    await this.db
      .updateTable('emailCampaignRecipients')
      .set({ status: 'pending' })
      .where('campaignId', '=', campaignId)
      .where('status', '=', 'failed')
      .execute();
    await this.db.updateTable('emailCampaigns').set({ completedAt: null }).where('id', '=', campaignId).execute();
  }

  async complete(campaignId: string) {
    await this.db.updateTable('emailCampaigns').set({ completedAt: new Date() }).where('id', '=', campaignId).execute();
  }
}
