import { Column, type Generated, Index, Table } from '@immich/sql-tools';

@Table({ name: 'announcements' })
@Index({ columns: ['expiresAt'] })
export class AnnouncementTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @Column()
  title!: string;

  @Column()
  body!: string;

  @Column()
  severity!: string;

  @Column({ type: 'boolean' })
  dismissable!: boolean;

  @Column({ type: 'boolean', default: false })
  showSignedOut!: Generated<boolean>;

  @Column({ nullable: true })
  linkLabel!: string | null;

  @Column({ nullable: true })
  linkUrl!: string | null;

  @Column({ type: 'timestamp with time zone' })
  expiresAt!: Date;

  @Column({ array: true, default: () => "'{}'" })
  apps!: Generated<string[]>;

  @Column({ array: true, default: () => "'{}'" })
  connectionTypes!: Generated<string[]>;

  @Column({ array: true, default: () => "'{}'" })
  featureFlags!: Generated<string[]>;

  @Column({ type: 'uuid', array: true, default: () => "'{}'" })
  testingGroupIds!: Generated<string[]>;

  @Column()
  createdBy!: string;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  updatedAt!: Generated<Date>;
}
