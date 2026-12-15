import { Injectable } from '@nestjs/common';
import { Insertable, Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { TicketAction } from 'src/schema/enum.js';
import { DB } from 'src/schema/index.js';
import { TicketTable } from 'src/schema/tables/ticket.table.js';
import { meterJson, metricsJson } from './repository.repository.js';

export type TicketTarget = { repositoryId: string } | { connectionId: string };

@Injectable()
export class TicketRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  create(ticket: Insertable<TicketTable>) {
    return this.db.insertInto('tickets').values(ticket).returningAll().executeTakeFirstOrThrow();
  }

  getPending(oidcState: string) {
    return this.db
      .selectFrom('tickets')
      .selectAll('tickets')
      .where('tickets.oidcState', '=', oidcState)
      .where('tickets.validAt', 'is', null)
      .where('tickets.consumedAt', 'is', null)
      .where('tickets.expiresAt', '>', new Date())
      .executeTakeFirst();
  }

  getActive(id: string, token: string) {
    return this.db
      .selectFrom('tickets')
      .leftJoin('repositories', 'repositories.id', 'tickets.repositoryId')
      .leftJoin('repositoryMetrics', 'repositoryMetrics.id', 'repositories.id')
      .leftJoin('repositoryMeter', 'repositoryMeter.repositoryId', 'repositories.id')
      .leftJoin('connections', 'connections.id', 'tickets.connectionId')
      .leftJoin('connectionMetrics', 'connectionMetrics.connectionId', 'connections.id')
      .select([
        'tickets.id',
        'tickets.action',
        'tickets.repositoryId',
        'repositories.name as repositoryName',
        'tickets.connectionId',
        'connections.name as connectionName',
        'connectionMetrics.sizeBytes as connectionSizeBytes',
      ])
      .select((eb) =>
        eb
          .selectFrom('repositories as connectionRepositories')
          .select((inner) => inner.fn.countAll<number>().as('count'))
          .whereRef('connectionRepositories.connectionId', '=', 'tickets.connectionId')
          .as('connectionRepositoryCount'),
      )
      .where('tickets.id', '=', id)
      .where('tickets.token', '=', token)
      .where('tickets.validAt', 'is not', null)
      .where('tickets.consumedAt', 'is', null)
      .where('tickets.expiresAt', '>', new Date())
      .select(metricsJson)
      .select(meterJson)
      .executeTakeFirst();
  }

  activate(id: string) {
    return this.db
      .updateTable('tickets')
      .set({ validAt: new Date() })
      .where('id', '=', id)
      .where('validAt', 'is', null)
      .where('expiresAt', '>', new Date())
      .returningAll()
      .executeTakeFirst();
  }

  spend(id: string, token: string, action: TicketAction, target: TicketTarget) {
    return this.db
      .updateTable('tickets')
      .set({ consumedAt: new Date() })
      .where('id', '=', id)
      .where('token', '=', token)
      .where('action', '=', action)
      .where((eb) =>
        'repositoryId' in target
          ? eb('repositoryId', '=', target.repositoryId)
          : eb('connectionId', '=', target.connectionId),
      )
      .where('validAt', 'is not', null)
      .where('consumedAt', 'is', null)
      .where('expiresAt', '>', new Date())
      .returningAll()
      .executeTakeFirst();
  }

  async deleteExpired() {
    // TODO: This fn has no call sites yet!
    // We need some kind of regular cron to clean up expired tickets...
    // I suppose this can be done alongside the repository prune automation
    await this.db.deleteFrom('tickets').where('expiresAt', '<', new Date()).execute();
  }
}
