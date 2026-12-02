import { Injectable } from '@nestjs/common';
import { Insertable, Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { DB } from '../schema/index.js';
import { ResticEndpointTable } from '../schema/tables/resticEndpoint.table.js';

@Injectable()
export class ResticEndpointRepository {
  constructor(@InjectKysely('orchestrator') private db: Kysely<DB>) {}

  create(endpoint: Insertable<ResticEndpointTable>) {
    return this.db
      .insertInto('futo_backups_restic_endpoints')
      .values(endpoint)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  get(id: string) {
    return this.db.selectFrom('futo_backups_restic_endpoints').selectAll().where('id', '=', id).executeTakeFirst();
  }

  getByName(name: string) {
    return this.db.selectFrom('futo_backups_restic_endpoints').selectAll().where('name', '=', name).executeTakeFirst();
  }

  getByRemoteId(remoteId: string) {
    return this.db
      .selectFrom('futo_backups_restic_endpoints')
      .selectAll()
      .where('remoteId', '=', remoteId)
      .executeTakeFirst();
  }

  getAll() {
    return this.db.selectFrom('futo_backups_restic_endpoints').selectAll().orderBy('createdAt').execute();
  }

  updateSecretHash(id: string, secretHash: string) {
    return this.db
      .updateTable('futo_backups_restic_endpoints')
      .where('id', '=', id)
      .set({ secretHash })
      .returningAll()
      .executeTakeFirst();
  }

  remove(id: string) {
    return this.db.deleteFrom('futo_backups_restic_endpoints').where('id', '=', id).execute();
  }
}
