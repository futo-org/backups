import { Column, ForeignKeyColumn, type Generated, Table, Unique } from '@immich/sql-tools';
import { EmailCampaignTable } from './emailCampaign.table.js';
import { UserTable } from './user.table.js';

export type EmailCampaignRecipientStatus = 'pending' | 'sent' | 'failed' | 'suppressed';

@Table({ name: 'emailCampaignRecipients' })
@Unique({ columns: ['campaignId', 'email'] })
export class EmailCampaignRecipientTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => EmailCampaignTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE', index: false })
  campaignId!: string;

  @ForeignKeyColumn(() => UserTable, { onUpdate: 'CASCADE', onDelete: 'SET NULL', nullable: true, index: true })
  userId!: string | null;

  @Column()
  email!: string;

  @Column()
  name!: string;

  @Column({ nullable: true })
  inviteCode!: string | null;

  @Column({ type: 'character varying', default: 'pending' })
  status!: Generated<EmailCampaignRecipientStatus>;

  @Column({ type: 'text', nullable: true })
  error!: string | null;

  @Column({ nullable: true })
  batchKey!: string | null;

  @Column({ nullable: true })
  providerMessageId!: string | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  sentAt!: Date | null;
}
