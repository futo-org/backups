import { z } from 'zod';

const ClerkWebhookEventSchema = z.object({
  type: z.string(),
  data: z
    .object({
      id: z.string().optional(),
      external_id: z.string().nullish(),
      primary_email_address_id: z.string().nullish(),
      email_addresses: z.array(z.object({ id: z.string(), email_address: z.string() }).loose()).optional(),
      first_name: z.string().nullish(),
      last_name: z.string().nullish(),
      updated_at: z.number().optional(),
    })
    .loose()
    .optional(),
});

export type ClerkWebhookEvent = z.infer<typeof ClerkWebhookEventSchema>;
export const parseClerkWebhookEvent = (value: unknown) => ClerkWebhookEventSchema.parse(value);
