import { Injectable } from '@nestjs/common';
import { Insertable, Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { DB } from '../schema/index.js';
import { ApiKeyTable } from '../schema/tables/apiKey.table.js';

@Injectable()
export class ApiKeyRepository {
  constructor(@InjectKysely('orchestrator') private db: Kysely<DB>) {}

  create(apiKey: Insertable<ApiKeyTable>) {
    return this.db.insertInto('futo_backups_api_keys').values(apiKey).returningAll().executeTakeFirstOrThrow();
  }

  getAll() {
    return this.db.selectFrom('futo_backups_api_keys').selectAll().orderBy('createdAt').execute();
  }

  getByHash(keyHash: string) {
    return this.db.selectFrom('futo_backups_api_keys').selectAll().where('keyHash', '=', keyHash).executeTakeFirst();
  }

  touch(id: string, lastUsedAt: Date) {
    return this.db.updateTable('futo_backups_api_keys').where('id', '=', id).set({ lastUsedAt }).execute();
  }

  async remove(id: string) {
    const { numDeletedRows } = await this.db
      .deleteFrom('futo_backups_api_keys')
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    return numDeletedRows > 0n;
  }
}
