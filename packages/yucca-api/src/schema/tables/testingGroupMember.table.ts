import { Column, ForeignKeyColumn, type Generated, Table, Unique } from '@immich/sql-tools';
import { TestingGroupTable } from './testingGroup.table.js';
import { TestingGroupInviteLinkTable } from './testingGroupInviteLink.table.js';
import { UserTable } from './user.table.js';

@Table({ name: 'testingGroupMembers' })
@Unique({ columns: ['testingGroupId', 'userId'] })
export class TestingGroupMemberTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => TestingGroupTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', index: false })
  testingGroupId!: string;

  @ForeignKeyColumn(() => UserTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', index: true })
  userId!: string;

  @ForeignKeyColumn(() => TestingGroupInviteLinkTable, {
    onUpdate: 'CASCADE',
    onDelete: 'SET NULL',
    nullable: true,
    index: true,
  })
  inviteLinkId!: string | null;

  @Column()
  addedBy!: string;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;
}
