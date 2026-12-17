import { Column, ForeignKeyColumn, type Generated, Table, Unique } from '@immich/sql-tools';
import type { BillingNoticeKind } from 'src/schema/enum.js';
import { UserTable } from './user.table.js';

@Table({ name: 'billingNotices' })
@Unique({ columns: ['userId', 'kind', 'reference'] })
export class BillingNoticeTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => UserTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', index: false })
  userId!: string;

  @Column()
  kind!: BillingNoticeKind;

  @Column()
  reference!: string;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;
}
