import { z } from 'zod';

export const billingAdminActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.enum(['resync', 'cancel_at_period_end', 'cancel_now', 'reactivate', 'open_provider']),
    reason: z.string().trim().min(1, 'Enter a reason').max(500),
  }),
  z.object({
    action: z.literal('resend_statement'),
    reason: z.string().trim().min(1, 'Enter a reason').max(500),
    invoiceId: z.string().min(1).max(255),
  }),
]);

export const billingAdminResultSchema = z.object({ url: z.url().optional() });

export type BillingAdminAction = z.infer<typeof billingAdminActionSchema>;
