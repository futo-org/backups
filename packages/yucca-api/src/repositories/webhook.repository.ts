import { Injectable } from '@nestjs/common';
import { Insertable, Kysely, sql, Updateable } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { inTransaction } from 'src/repositories/transaction.js';
import { WebhookDeliveryStatus, WebhookDisabledReason } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { WebhookEndpointTable } from 'src/schema/tables/webhookEndpoint.table.js';
import { toCursorPage } from 'src/utils/pagination.js';

const endpointColumns = [
  'webhookEndpoints.id',
  'webhookEndpoints.url',
  'webhookEndpoints.description',
  'webhookEndpoints.eventTypes',
  'webhookEndpoints.disabledAt',
  'webhookEndpoints.disabledReason',
  'webhookEndpoints.failingSince',
  'webhookEndpoints.createdAt',
] as const;

const deliveryColumns = [
  'webhookDeliveries.id',
  'webhookDeliveries.endpointId',
  'webhookDeliveries.messageId',
  'webhookDeliveries.eventType',
  'webhookDeliveries.payload',
  'webhookDeliveries.status',
  'webhookDeliveries.attempts',
  'webhookDeliveries.nextAttemptAt',
  'webhookDeliveries.lastAttemptAt',
  'webhookDeliveries.responseStatus',
  'webhookDeliveries.responseBody',
  'webhookDeliveries.error',
  'webhookDeliveries.createdAt',
] as const;

const signingColumns = [
  'webhookEndpoints.url',
  'webhookEndpoints.secret',
  'webhookEndpoints.previousSecret',
  'webhookEndpoints.previousSecretExpiresAt',
] as const;

export interface WebhookMessage {
  userId: string;
  messageId: string;
  eventType: string;
  payload: unknown;
}

export interface WebhookAttempt {
  status: WebhookDeliveryStatus;
  nextAttemptAt: Date | null;
  responseStatus: number | null;
  responseBody: string | null;
  error: string | null;
}

@Injectable()
export class WebhookRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  getEndpoints(userId: string) {
    return this.db
      .selectFrom('webhookEndpoints')
      .select(endpointColumns)
      .where('userId', '=', userId)
      .orderBy('createdAt', 'asc')
      .orderBy('id', 'asc')
      .execute();
  }

  getOwnedEndpoint(userId: string, id: string) {
    return this.db
      .selectFrom('webhookEndpoints')
      .select([...endpointColumns, ...signingColumns])
      .where('id', '=', id)
      .where('userId', '=', userId)
      .executeTakeFirst();
  }

  createWithinLimit(endpoint: Insertable<WebhookEndpointTable>, limit: number) {
    return inTransaction(this.db, async (transaction) => {
      await transaction.selectFrom('users').select('id').where('id', '=', endpoint.userId).forUpdate().execute();

      const { count } = await transaction
        .selectFrom('webhookEndpoints')
        .select((eb) => eb.fn.countAll<string>().as('count'))
        .where('userId', '=', endpoint.userId)
        .executeTakeFirstOrThrow();
      if (Number(count) >= limit) {
        return;
      }

      return transaction
        .insertInto('webhookEndpoints')
        .values(endpoint)
        .returning(endpointColumns)
        .executeTakeFirstOrThrow();
    });
  }

  updateOwned(userId: string, id: string, changes: Updateable<WebhookEndpointTable>) {
    return inTransaction(this.db, async (transaction) => {
      const endpoint = await transaction
        .updateTable('webhookEndpoints')
        .set({ ...changes, updatedAt: new Date() })
        .where('id', '=', id)
        .where('userId', '=', userId)
        .returning(endpointColumns)
        .executeTakeFirst();
      if (endpoint?.disabledAt) {
        await this.abandonPending(transaction, id);
      }
      return endpoint;
    });
  }

  rotateSecret(userId: string, id: string, secret: string, previousSecretExpiresAt: Date) {
    return this.db
      .updateTable('webhookEndpoints')
      .set((eb) => ({
        previousSecret: eb.ref('secret'),
        previousSecretExpiresAt,
        secret,
        updatedAt: new Date(),
      }))
      .where('id', '=', id)
      .where('userId', '=', userId)
      .returning(endpointColumns)
      .executeTakeFirst();
  }

  async deleteOwned(userId: string, id: string) {
    const row = await this.db
      .deleteFrom('webhookEndpoints')
      .where('id', '=', id)
      .where('userId', '=', userId)
      .returning('id')
      .executeTakeFirst();
    return row !== undefined;
  }

  getRepositorySubject(repositoryId: string, eventType: string) {
    return this.db
      .selectFrom('repositories')
      .innerJoin('connections', 'connections.id', 'repositories.connectionId')
      .innerJoin('users', 'users.id', 'repositories.userId')
      .select([
        'users.id as userId',
        'repositories.id as repositoryId',
        'repositories.name as repositoryName',
        'connections.id as connectionId',
        'connections.name as connectionName',
        'connections.type as connectionType',
      ])
      .where('repositories.id', '=', repositoryId)
      .where('users.disabled', '=', false)
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom('webhookEndpoints')
            .whereRef('webhookEndpoints.userId', '=', 'users.id')
            .where('webhookEndpoints.disabledAt', 'is', null)
            .where(sql<boolean>`${eventType} = any(${sql.ref('webhookEndpoints.eventTypes')})`),
        ),
      )
      .executeTakeFirst();
  }

  async enqueue({ userId, messageId, eventType, payload }: WebhookMessage) {
    const result = await this.db
      .insertInto('webhookDeliveries')
      .columns(['endpointId', 'messageId', 'eventType', 'payload', 'status', 'nextAttemptAt'])
      .expression((eb) =>
        eb
          .selectFrom('webhookEndpoints')
          .select((eb) => [
            'webhookEndpoints.id',
            eb.val(messageId).as('messageId'),
            eb.val(eventType).as('eventType'),
            sql`${payload}::jsonb`.as('payload'),
            eb.val(WebhookDeliveryStatus.Pending).as('status'),
            eb.val(new Date()).as('nextAttemptAt'),
          ])
          .where('webhookEndpoints.userId', '=', userId)
          .where('webhookEndpoints.disabledAt', 'is', null)
          .where(sql<boolean>`${eventType} = any(${sql.ref('webhookEndpoints.eventTypes')})`),
      )
      .executeTakeFirst();
    return Number(result.numInsertedOrUpdatedRows ?? 0);
  }

  recordDelivery(
    endpointId: string,
    { messageId, eventType, payload }: Omit<WebhookMessage, 'userId'>,
    attempt: WebhookAttempt,
  ) {
    return this.db
      .insertInto('webhookDeliveries')
      .values({
        endpointId,
        messageId,
        eventType,
        payload,
        status: attempt.status,
        attempts: 1,
        lastAttemptAt: new Date(),
        nextAttemptAt: attempt.nextAttemptAt,
        responseStatus: attempt.responseStatus,
        responseBody: attempt.responseBody,
        error: attempt.error,
      })
      .returning(deliveryColumns)
      .executeTakeFirstOrThrow();
  }

  claimDue(limit: number, leaseUntil: Date) {
    return this.db
      .updateTable('webhookDeliveries')
      .from('webhookEndpoints')
      .set((eb) => ({
        attempts: eb('webhookDeliveries.attempts', '+', 1),
        lastAttemptAt: new Date(),
        nextAttemptAt: leaseUntil,
      }))
      .whereRef('webhookEndpoints.id', '=', 'webhookDeliveries.endpointId')
      .where('webhookDeliveries.id', 'in', (eb) =>
        eb
          .selectFrom('webhookDeliveries as due')
          .innerJoin('webhookEndpoints as endpoint', 'endpoint.id', 'due.endpointId')
          .select('due.id')
          .where('due.status', '=', WebhookDeliveryStatus.Pending)
          .where('due.nextAttemptAt', '<=', new Date())
          .where('endpoint.disabledAt', 'is', null)
          .orderBy('due.nextAttemptAt')
          .limit(limit)
          .forUpdate()
          .skipLocked(),
      )
      .returning([
        'webhookDeliveries.id',
        'webhookDeliveries.endpointId',
        'webhookDeliveries.messageId',
        'webhookDeliveries.payload',
        'webhookDeliveries.attempts',
        ...signingColumns,
      ])
      .execute();
  }

  async recordAttempt(
    id: string,
    claimedAttempt: number,
    { status, nextAttemptAt, responseStatus, responseBody, error }: WebhookAttempt,
  ) {
    const row = await this.db
      .updateTable('webhookDeliveries')
      .set({ status, nextAttemptAt, responseStatus, responseBody, error })
      .where('id', '=', id)
      .where('attempts', '=', claimedAttempt)
      .where('status', '=', WebhookDeliveryStatus.Pending)
      .returning('id')
      .executeTakeFirst();
    return row !== undefined;
  }

  async markHealthy(endpointId: string) {
    await this.db
      .updateTable('webhookEndpoints')
      .set({ failingSince: null, lastFailedAt: null })
      .where('id', '=', endpointId)
      .where('failingSince', 'is not', null)
      .execute();
  }

  async markFailing(
    endpointId: string,
    now: Date,
    { streakEndedBefore, disableIfFailingBefore }: { streakEndedBefore: Date; disableIfFailingBefore: Date },
  ) {
    return inTransaction(this.db, async (transaction) => {
      const endpoint = await transaction
        .updateTable('webhookEndpoints')
        .set((eb) => ({
          failingSince: eb
            .case()
            .when(eb.or([eb('lastFailedAt', 'is', null), eb('lastFailedAt', '<', streakEndedBefore)]))
            .then(now)
            .else(eb.ref('failingSince'))
            .end(),
          lastFailedAt: now,
        }))
        .where('id', '=', endpointId)
        .where('disabledAt', 'is', null)
        .returning('failingSince')
        .executeTakeFirst();
      if (!endpoint?.failingSince || endpoint.failingSince > disableIfFailingBefore) {
        return false;
      }

      await transaction
        .updateTable('webhookEndpoints')
        .set({ disabledAt: now, disabledReason: WebhookDisabledReason.Failing, updatedAt: now })
        .where('id', '=', endpointId)
        .execute();
      await this.abandonPending(transaction, endpointId);
      return true;
    });
  }

  async getDeliveries({ endpointId, cursor, limit }: { endpointId: string; cursor?: string; limit: number }) {
    const rows = await this.db
      .selectFrom('webhookDeliveries')
      .select(deliveryColumns)
      .where('endpointId', '=', endpointId)
      .$if(cursor !== undefined, (qb) =>
        qb.where(
          sql<boolean>`(${sql.ref('webhookDeliveries.createdAt')}, ${sql.ref('webhookDeliveries.id')}) < (
            SELECT "createdAt", "id" FROM "webhookDeliveries" WHERE "id" = ${cursor} AND "endpointId" = ${endpointId}
          )`,
        ),
      )
      .orderBy('createdAt', 'desc')
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .execute();
    return toCursorPage(rows, limit, (row) => row.id);
  }

  async deleteFinishedBefore(before: Date) {
    const result = await this.db
      .deleteFrom('webhookDeliveries')
      .where('status', '!=', WebhookDeliveryStatus.Pending)
      .where('createdAt', '<', before)
      .executeTakeFirst();
    return Number(result.numDeletedRows);
  }

  private async abandonPending(transaction: Kysely<DB>, endpointId: string) {
    await transaction
      .updateTable('webhookDeliveries')
      .set({ status: WebhookDeliveryStatus.Failed, nextAttemptAt: null, error: 'The endpoint was disabled' })
      .where('endpointId', '=', endpointId)
      .where('status', '=', WebhookDeliveryStatus.Pending)
      .where('nextAttemptAt', 'is not', null)
      .execute();
  }
}
