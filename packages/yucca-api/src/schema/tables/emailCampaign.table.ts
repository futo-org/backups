import { Column, type Generated, Table } from '@immich/sql-tools';

export interface EmailCampaignAudience {
  allUsers: boolean;
  includeDisabled: boolean;
  userIds: string[];
  emails: string[];
  featureFlags: string[];
  connectionTypes: string[];
  allowlistPending: boolean;
}

@Table({ name: 'emailCampaigns' })
export class EmailCampaignTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @Column()
  subject!: string;

  @Column({ type: 'text' })
  markdown!: string;

  @Column({ nullable: true })
  preview!: string | null;

  @Column({ type: 'jsonb' })
  audience!: EmailCampaignAudience;

  @Column()
  createdBy!: string;

  @Column({ type: 'integer' })
  recipientCount!: number;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;

  @Column({ type: 'timestamp with time zone', nullable: true })
  completedAt!: Date | null;

  @Column({ nullable: true })
  leaseOwner!: string | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  leaseExpiresAt!: Date | null;
}
