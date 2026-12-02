import { Column, type Generated, PrimaryColumn, Table, type Timestamp } from '@immich/sql-tools';

@Table({ name: 'futo_backups_restic_endpoints' })
export class ResticEndpointTable {
  @PrimaryColumn({ type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @Column({ type: 'text', unique: true })
  name!: string;

  @Column({ type: 'text' })
  secretHash!: string;

  @Column({ type: 'text', unique: true })
  remoteId!: string;

  @Column({ type: 'boolean', default: false })
  appendOnly!: Generated<boolean>;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Timestamp>;
}
