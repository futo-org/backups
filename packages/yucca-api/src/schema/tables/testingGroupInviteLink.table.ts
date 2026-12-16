import { Column, ForeignKeyColumn, type Generated, Table } from '@immich/sql-tools';
import { TestingGroupTable } from './testingGroup.table.js';

@Table({ name: 'testingGroupInviteLinks' })
export class TestingGroupInviteLinkTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => TestingGroupTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', index: true })
  testingGroupId!: string;

  @Column({ nullable: true })
  label!: string | null;

  @Column({ unique: true })
  token!: string;

  @Column({ type: 'integer', nullable: true })
  maxUses!: number | null;

  @Column({ type: 'integer', default: 0 })
  uses!: Generated<number>;

  @Column({ type: 'timestamp with time zone', nullable: true })
  expiresAt!: Date | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  revokedAt!: Date | null;

  @Column()
  createdBy!: string;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;
}
