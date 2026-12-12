import { Column, type Generated, Index, Table } from '@immich/sql-tools';

@Table({ name: 'repositoryMeterHistory' })
@Index({ name: 'repositoryMeterHistory_userId_timestamp_idx', columns: ['userId', 'timestamp'] })
export class RepositoryMeterHistoryTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @Column({ type: 'uuid', index: true })
  repositoryId!: string;

  @Column({ type: 'uuid' })
  userId!: string;

  @Column({ type: 'uuid' })
  connectionId!: string;

  @Column()
  connectionType!: string;

  @Column({ type: 'bigint' })
  sizeBytes!: number;

  @Column({ type: 'bigint' })
  objectCount!: number;

  @Column({ type: 'text', default: 'local-dev' })
  storageClusterCode!: string;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  timestamp!: Generated<Date>;
}
