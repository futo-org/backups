import { Column, type Generated, Index, Table } from '@immich/sql-tools';

@Table({ name: 'testingGroups' })
@Index({ name: 'testingGroups_lower_name_uq', unique: true, expression: 'lower("name")' })
export class TestingGroupTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @Column()
  name!: string;

  @Column({ nullable: true })
  description!: string | null;

  @Column({ nullable: true })
  stage!: string | null;

  @Column({ array: true, default: () => "'{}'" })
  flags!: Generated<string[]>;

  @Column({ type: 'boolean', default: () => 'false' })
  discordTesterRole!: Generated<boolean>;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  updatedAt!: Generated<Date>;
}
