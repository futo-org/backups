import { Column, ForeignKeyColumn, type Generated, Index, Table } from '@immich/sql-tools';
import { WebhookDeliveryStatus } from 'src/schema/enum.js';
import { WebhookEndpointTable } from './webhookEndpoint.table.js';

@Table({ name: 'webhookDeliveries' })
@Index({ name: 'webhookDeliveries_due_idx', columns: ['nextAttemptAt'], where: `"status" = 'pending'` })
export class WebhookDeliveryTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @ForeignKeyColumn(() => WebhookEndpointTable, { onUpdate: 'CASCADE', onDelete: 'CASCADE' })
  endpointId!: string;

  @Column()
  messageId!: string;

  @Column()
  eventType!: string;

  @Column({ type: 'jsonb' })
  payload!: unknown;

  @Column()
  status!: WebhookDeliveryStatus;

  @Column({ type: 'integer', default: 0 })
  attempts!: Generated<number>;

  @Column({ type: 'timestamp with time zone', nullable: true })
  nextAttemptAt!: Date | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  lastAttemptAt!: Date | null;

  @Column({ type: 'integer', nullable: true })
  responseStatus!: number | null;

  @Column({ nullable: true })
  responseBody!: string | null;

  @Column({ nullable: true })
  error!: string | null;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;
}
