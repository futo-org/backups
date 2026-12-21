import { Column, ForeignKeyColumn, type Generated, Table } from '@immich/sql-tools';
import { WebhookDisabledReason } from 'src/schema/enum.js';
import { UserTable } from './user.table.js';

@Table({ name: 'webhookEndpoints' })
export class WebhookEndpointTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => UserTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE' })
  userId!: string;

  @Column()
  url!: string;

  @Column({ default: '' })
  description!: Generated<string>;

  @Column({ array: true })
  eventTypes!: string[];

  @Column()
  secret!: string;

  @Column({ nullable: true })
  previousSecret!: string | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  previousSecretExpiresAt!: Date | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  disabledAt!: Date | null;

  @Column({ nullable: true })
  disabledReason!: WebhookDisabledReason | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  failingSince!: Date | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  lastFailedAt!: Date | null;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  updatedAt!: Generated<Date>;
}
