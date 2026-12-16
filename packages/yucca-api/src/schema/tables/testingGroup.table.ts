import { Column, type Generated, Table } from '@immich/sql-tools';

@Table({ name: 'testingGroups' })
export class TestingGroupTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @Column({ unique: true })
  name!: string;

  @Column({ nullable: true })
  description!: string | null;

  @Column({ nullable: true })
  stage!: string | null;

  @Column({ array: true, default: () => "'{}'" })
  flags!: Generated<string[]>;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  updatedAt!: Generated<Date>;
}
