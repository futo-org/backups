import { Injectable } from '@nestjs/common';
import { Insertable, Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { DB } from 'src/schema/index.js';
import { SupportLogSessionTable } from 'src/schema/tables/supportLogSession.table.js';

export type SupportLogSessionStats = {
  lines: number;
  bytes: number;
  batches: number;
  droppedLines: number;
  lastBatchAt?: Date;
  finished: boolean;
};

@Injectable()
export class SupportLogSessionRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  create(session: Insertable<SupportLogSessionTable>) {
    return this.db.insertInto('supportLogSessions').values(session).returningAll().executeTakeFirstOrThrow();
  }

  getById(id: string) {
    return this.db.selectFrom('supportLogSessions').selectAll().where('id', '=', id).executeTakeFirst();
  }

  async getByUser(userId: string, limit = 100) {
    const sessions = await this.db
      .selectFrom('supportLogSessions')
      .selectAll()
      .where('userId', '=', userId)
      .orderBy('createdAt', 'desc')
      .limit(limit)
      .execute();

    return sessions.map((session) => ({
      ...session,
      lineCount: Number(session.lineCount),
      byteCount: Number(session.byteCount),
      batchCount: Number(session.batchCount),
      droppedLineCount: Number(session.droppedLineCount),
    }));
  }

  addStats(id: string, reportId: string, stats: SupportLogSessionStats): Promise<'applied' | 'duplicate' | 'missing'> {
    return this.db.transaction().execute(async (trx) => {
      const session = await trx
        .selectFrom('supportLogSessions')
        .select('id')
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (!session) {
        return 'missing';
      }

      const report = await trx
        .insertInto('supportLogSessionReports')
        .values({ id: reportId, sessionId: id })
        .onConflict((oc) => oc.column('id').doNothing())
        .returning('id')
        .executeTakeFirst();
      if (!report) {
        return 'duplicate';
      }

      await this.incrementStats(trx, id, stats);
      return 'applied';
    });
  }

  private incrementStats(
    db: Kysely<DB>,
    id: string,
    { lines, bytes, batches, droppedLines, lastBatchAt, finished }: SupportLogSessionStats,
  ) {
    return db
      .updateTable('supportLogSessions')
      .set((eb) => ({
        lineCount: eb('lineCount', '+', lines),
        byteCount: eb('byteCount', '+', bytes),
        batchCount: eb('batchCount', '+', batches),
        droppedLineCount: eb('droppedLineCount', '+', droppedLines),
        lastBatchAt: lastBatchAt
          ? sql<Date>`greatest(${eb.ref('lastBatchAt')}, ${lastBatchAt})`
          : eb.ref('lastBatchAt'),
        finishedAt: finished ? sql<Date>`coalesce(${eb.ref('finishedAt')}, now())` : eb.ref('finishedAt'),
      }))
      .where('id', '=', id)
      .execute();
  }
}
