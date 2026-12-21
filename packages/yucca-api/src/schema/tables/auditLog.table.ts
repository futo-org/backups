import { Column, ForeignKeyColumn, type Generated, Table } from '@immich/sql-tools';
import { BillingStaffAction } from 'src/enum.js';
import { AuditAction } from 'src/schema/enum.js';
import { audit_action_enum } from '../enums.js';
import { UserTable } from './user.table.js';

export type AuditLogDetail =
  | { ticket: { id: string; validAt: Date | null }; repository: Record<string, unknown> }
  | { staffSub: string; reason: string; billingAction?: BillingStaffAction; invoiceId?: string }
  | {
      staffSub: string;
      reason: string;
      user: { id: string; sub: string; email: string };
      deleteFromAuthProvider: boolean;
    };

@Table({ name: 'auditLog' })
export class AuditLogTable {
  @Column({ primary: true, type: 'uuid', default: () => 'gen_random_uuid()' })
  id!: Generated<string>;

  @Column({ type: 'enum', enum: audit_action_enum })
  action!: AuditAction;

  @ForeignKeyColumn(() => UserTable, { onUpdate: 'CASCADE', onDelete: 'SET NULL', nullable: true, index: true })
  userId!: string | null;

  @Column({ type: 'jsonb' })
  detail!: AuditLogDetail;

  @Column({ type: 'timestamp with time zone', default: () => 'now()' })
  createdAt!: Generated<Date>;
}
