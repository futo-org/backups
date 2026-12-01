import { Injectable } from '@nestjs/common';
import { Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { DB } from 'src/schema/index.js';
import { EmailSuppressionReason } from 'src/schema/tables/emailSuppression.table.js';

@Injectable()
export class EmailSuppressionRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  async add(email: string, reason: EmailSuppressionReason, source: string, detail: string | null = null) {
    await this.db
      .insertInto('emailSuppressions')
      .values({ email: email.toLowerCase(), reason, source, detail })
      .onConflict((oc) => oc.columns(['email', 'reason']).doNothing())
      .execute();
  }

  async remove(email: string, reasons: EmailSuppressionReason[]) {
    await this.db
      .deleteFrom('emailSuppressions')
      .where('email', '=', email.toLowerCase())
      .where('reason', 'in', reasons)
      .execute();
  }

  async reasons(email: string): Promise<EmailSuppressionReason[]> {
    const rows = await this.db
      .selectFrom('emailSuppressions')
      .select('reason')
      .where('email', '=', email.toLowerCase())
      .execute();
    return rows.map((row) => row.reason);
  }
}
