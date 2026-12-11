import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const EmailTokenQuerySchema = z.object({ token: z.string().min(1).max(1024) }).meta({ id: 'EmailTokenQueryDto' });

const EmailSubscriptionSchema = z
  .object({
    email: z.string(),
    subscribed: z.boolean().describe('Whether marketing email reaches this address'),
    bounced: z.boolean().describe('Email to this address bounced, so nothing is sent to it'),
  })
  .meta({ id: 'EmailSubscriptionDto' });

const ResendWebhookEventSchema = z.object({
  type: z.string(),
  data: z
    .object({
      to: z.array(z.string()).optional(),
      bounce: z.object({ type: z.string().optional(), message: z.string().optional() }).optional(),
    })
    .loose()
    .optional(),
});

export type ResendWebhookEvent = z.infer<typeof ResendWebhookEventSchema>;
export const parseResendWebhookEvent = (value: unknown) => ResendWebhookEventSchema.parse(value);

export class EmailTokenQueryDto extends createZodDto(EmailTokenQuerySchema) {}
export class EmailSubscriptionDto extends createZodDto(EmailSubscriptionSchema) {}
