import { Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { DB } from 'src/schema/index.js';
import { EmailSuppressionReason } from 'src/schema/tables/emailSuppression.table.js';
import { chunked } from 'src/utils/chunked.js';
import { toCursorPage } from 'src/utils/pagination.js';

@Injectable()
export class EmailSuppressionRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  async list({ cursor, limit, q }: { cursor?: string; limit: number; q?: string }) {
    const pattern = `%${q?.toLowerCase().replaceAll(/[%_\\]/g, String.raw`\$&`)}%`;
    const rows = await this.db
      .selectFrom('emailSuppressions')
      .selectAll()
      .$if(q !== undefined, (qb) => qb.where('email', 'like', pattern))
      .$if(cursor !== undefined, (qb) =>
        qb.where(
          sql<boolean>`("createdAt", "id") < (select "createdAt", "id" from "emailSuppressions" where "id" = ${cursor!})`,
        ),
      )
      .orderBy('createdAt', 'desc')
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .execute();

    return toCursorPage(rows, limit, (row) => row.id);
  }

  async add(email: string, reason: EmailSuppressionReason, source: string, detail: string | null = null) {
    await this.db
      .insertInto('emailSuppressions')
      .values({ email: email.toLowerCase(), reason, source, detail })
      .onConflict((oc) => oc.columns(['email', 'reason']).doNothing())
      .execute();

    return this.db
      .selectFrom('emailSuppressions')
      .selectAll()
      .where('email', '=', email.toLowerCase())
      .where('reason', '=', reason)
      .executeTakeFirstOrThrow();
  }

  async remove(email: string, reasons: EmailSuppressionReason[]) {
    await this.db
      .deleteFrom('emailSuppressions')
      .where('email', '=', email.toLowerCase())
      .where('reason', 'in', reasons)
      .execute();
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.db.deleteFrom('emailSuppressions').where('id', '=', id).executeTakeFirst();
    return result.numDeletedRows > 0n;
  }

  async reasons(email: string): Promise<EmailSuppressionReason[]> {
    const rows = await this.db
      .selectFrom('emailSuppressions')
      .select('reason')
      .where('email', '=', email.toLowerCase())
      .execute();
    return rows.map((row) => row.reason);
  }

  async suppressedAmong(emails: string[], reasons: EmailSuppressionReason[]): Promise<Set<string>> {
    const suppressed = new Set<string>();
    if (reasons.length === 0) {
      return suppressed;
    }
    for (const chunk of chunked(emails)) {
      const rows = await this.db
        .selectFrom('emailSuppressions')
        .select('email')
        .distinct()
        .where('email', 'in', chunk)
        .where('reason', 'in', reasons)
        .execute();
      for (const row of rows) {
        suppressed.add(row.email);
      }
    }
    return suppressed;
  }
}
