import { Check, Column, ForeignKeyColumn, type Generated, Table } from '@immich/sql-tools';
import { TicketAction } from 'src/schema/enum.js';
import { ticket_action_enum } from '../enums.js';
import { ConnectionTable } from './connection.table.js';
import { RepositoryTable } from './repository.table.js';
import { UserTable } from './user.table.js';

@Table({ name: 'tickets' })
@Check({ name: 'tickets_target_check', expression: '("repositoryId" IS NULL) <> ("connectionId" IS NULL)' })
export class TicketTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @Column({ unique: true })
  token!: string;

  @Column({ unique: true })
  oidcState!: string;

  @Column()
  oidcCodeVerifier!: string;

  @ForeignKeyColumn(() => UserTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', index: true })
  userId!: string;

  @ForeignKeyColumn(() => RepositoryTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', nullable: true, index: true })
  repositoryId!: string | null;

  @ForeignKeyColumn(() => ConnectionTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', nullable: true, index: true })
  connectionId!: string | null;

  @Column({ type: 'enum', enum: ticket_action_enum })
  action!: TicketAction;

  @Column({ type: 'timestamp with time zone', nullable: true })
  validAt!: Date | null;

  @Column({ type: 'timestamp with time zone' })
  expiresAt!: Date;

  @Column({ type: 'timestamp with time zone', nullable: true })
  consumedAt!: Date | null;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;
}
