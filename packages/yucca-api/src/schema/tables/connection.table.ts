import { Column, ForeignKeyColumn, type Generated, Table, TriggerFunction } from '@immich/sql-tools';
import { connections_default_client_name } from '../functions.js';
import { UserTable } from './user.table.js';

@Table({ name: 'connections' })
@TriggerFunction({
  timing: 'before',
  actions: ['insert'],
  scope: 'row',
  function: connections_default_client_name,
})
export class ConnectionTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => UserTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', index: true })
  userId!: string;

  @Column()
  type!: string;

  @Column()
  name!: string;

  @Column()
  clientName!: string;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;

  @Column({ type: 'timestamp with time zone', nullable: true })
  lastSeenAt!: Date | null;
}
