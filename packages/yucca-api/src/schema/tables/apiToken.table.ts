import { Column, ForeignKeyColumn, type Generated, Table } from '@immich/sql-tools';
import { UserTable } from './user.table.js';

@Table({ name: 'apiTokens' })
export class ApiTokenTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => UserTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE' })
  userId!: string;

  @Column()
  name!: string;

  @Column({ unique: true })
  tokenHash!: string;

  @Column()
  prefix!: string;

  @Column({ array: true })
  scopes!: string[];

  @Column({ type: 'timestamp with time zone', nullable: true })
  expiresAt!: Date | null;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;

  @Column({ type: 'timestamp with time zone', nullable: true })
  lastUsedAt!: Date | null;

  @Column({ nullable: true })
  lastUsedIp!: string | null;
}
