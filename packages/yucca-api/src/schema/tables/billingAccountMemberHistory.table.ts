import { Column, type Generated, Table } from '@immich/sql-tools';

@Table({ name: 'billingAccountMemberHistory' })
export class BillingAccountMemberHistoryTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @Column({ type: 'uuid', index: true })
  userId!: string;

  @Column({ type: 'uuid', index: true })
  ownerId!: string;

  @Column({ type: 'timestamp with time zone' })
  joinedAt!: Date;

  @Column({ type: 'timestamp with time zone', nullable: true })
  leftAt!: Date | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  waitLiftedAt!: Date | null;
}
