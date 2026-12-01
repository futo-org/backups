import { Column, type Generated, Table, Unique } from '@immich/sql-tools';

export type EmailSuppressionReason = 'unsubscribed' | 'complained' | 'bounced';

@Table({ name: 'emailSuppressions' })
@Unique({ columns: ['email', 'reason'] })
export class EmailSuppressionTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @Column()
  email!: string;

  @Column()
  reason!: EmailSuppressionReason;

  @Column()
  source!: string;

  @Column({ type: 'text', nullable: true })
  detail!: string | null;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;
}
