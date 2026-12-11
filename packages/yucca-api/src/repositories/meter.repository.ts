import { Injectable } from '@nestjs/common';
import { Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { DB } from 'src/schema/index.js';

type MeterReading = { sizeBytes: number; objectCount: number; storageClusterCode: string };

@Injectable()
export class MeterRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  record(repositoryId: string, { sizeBytes, objectCount, storageClusterCode }: MeterReading) {
    const row = { repositoryId, sizeBytes, objectCount, storageClusterCode, timestamp: new Date() };

    return this.db.transaction().execute(async (tx) => {
      await tx
        .insertInto('repositoryMeter')
        .values(row)
        .onConflict((oc) =>
          oc
            .column('repositoryId')
            .doUpdateSet({ sizeBytes, objectCount, storageClusterCode, timestamp: row.timestamp }),
        )
        .execute();

      await tx
        .insertInto('repositoryMeterHistory')
        .columns([
          'repositoryId',
          'userId',
          'connectionId',
          'connectionType',
          'sizeBytes',
          'objectCount',
          'storageClusterCode',
          'timestamp',
        ])
        .expression((eb) =>
          eb
            .selectFrom('repositories')
            .innerJoin('connections', 'connections.id', 'repositories.connectionId')
            .select([
              'repositories.id',
              'repositories.userId',
              'repositories.connectionId',
              'connections.type',
              eb.cast<number>(eb.val(sizeBytes), 'bigint').as('sizeBytes'),
              eb.cast<number>(eb.val(objectCount), 'bigint').as('objectCount'),
              eb.cast<string>(eb.val(storageClusterCode), 'text').as('storageClusterCode'),
              eb.cast<Date>(eb.val(row.timestamp), 'timestamptz').as('timestamp'),
            ])
            .where('repositories.id', '=', repositoryId),
        )
        .execute();
    });
  }
}
