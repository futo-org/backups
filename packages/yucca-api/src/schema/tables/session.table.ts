import { Column, ForeignKeyColumn, type Generated, Table } from '@immich/sql-tools';
import { ConnectionTable } from './connection.table.js';
import { UserTable } from './user.table.js';

@Table({ name: 'sessions' })
export class SessionTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => UserTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE' })
  userId!: string;

  @Column({ index: true, unique: true })
  accessToken!: string;

  @ForeignKeyColumn(() => ConnectionTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', nullable: true, index: true })
  connectionId!: string | null;

  @Column({ nullable: true })
  kind!: string | null;

  @Column({ type: 'timestamp with time zone', nullable: true, default: () => 'now()' })
  createdAt!: Generated<Date | null>;

  @Column({ type: 'timestamp with time zone', nullable: true })
  lastSeenAt!: Date | null;

  @Column({ nullable: true })
  lastSeenIp!: string | null;

  @Column({ nullable: true })
  userAgent!: string | null;
}
