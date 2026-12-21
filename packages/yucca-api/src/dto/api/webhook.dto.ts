import { isoDatetimeToDate, singleLineText } from '@common/server';
import { createZodDto } from 'nestjs-zod';
import { DEFAULT_PAGE_SIZE } from 'src/dto/api/pagination.dto.js';
import { WebhookEventType } from 'src/enum.js';
import { WebhookDeliveryStatus, WebhookDisabledReason } from 'src/schema/enum.js';
import { MAX_WEBHOOK_URL_LENGTH } from 'src/utils/webhookUrl.js';
import { z } from 'zod';

const WebhookEventTypeSchema = z.enum(WebhookEventType).meta({ id: 'WebhookEventType' });

const SubscribedEventTypesSchema = z
  .array(WebhookEventTypeSchema.refine((type) => type !== WebhookEventType.Test, 'webhook.test is always delivered'))
  .min(1)
  .transform((types) => [...new Set(types)]);

const WebhookEndpointSchema = z
  .object({
    id: z.string(),
    url: z.string(),
    description: z.string(),
    eventTypes: z.array(WebhookEventTypeSchema),
    enabled: z.boolean(),
    disabledAt: isoDatetimeToDate.nullable(),
    disabledReason: z
      .enum(WebhookDisabledReason)
      .meta({ id: 'WebhookDisabledReason' })
      .nullable()
      .describe('`failing`: disabled automatically after every delivery failed for 5 days'),
    failingSince: isoDatetimeToDate.nullable().describe('Set while deliveries keep failing; cleared by a success'),
    createdAt: isoDatetimeToDate,
  })
  .meta({ id: 'WebhookEndpointDto' });

const WebhookEndpointListResponseSchema = z
  .object({ endpoints: z.array(WebhookEndpointSchema) })
  .meta({ id: 'WebhookEndpointListResponseDto' });

const WebhookEndpointCreateRequestSchema = z
  .object({
    url: z.string().max(MAX_WEBHOOK_URL_LENGTH),
    description: singleLineText.max(200).default(''),
    eventTypes: SubscribedEventTypesSchema,
  })
  .meta({ id: 'WebhookEndpointCreateRequestDto' });

const WebhookEndpointUpdateRequestSchema = z
  .object({
    url: z.string().max(MAX_WEBHOOK_URL_LENGTH).optional(),
    description: singleLineText.max(200).optional(),
    eventTypes: SubscribedEventTypesSchema.optional(),
    enabled: z.boolean().optional().describe('Enabling clears an automatic disable'),
  })
  .meta({ id: 'WebhookEndpointUpdateRequestDto' });

const WebhookEndpointSecretResponseSchema = z
  .object({
    endpoint: WebhookEndpointSchema,
    secret: z.string().describe('Shown once. Verify the webhook-signature header with it (Standard Webhooks).'),
  })
  .meta({ id: 'WebhookEndpointSecretResponseDto' });

const WebhookDeliverySchema = z
  .object({
    id: z.string(),
    messageId: z.string().describe('Sent as the webhook-id header; identical across retries'),
    eventType: WebhookEventTypeSchema,
    payload: z.record(z.string(), z.unknown()),
    status: z.enum(WebhookDeliveryStatus).meta({ id: 'WebhookDeliveryStatus' }),
    attempts: z.int(),
    nextAttemptAt: isoDatetimeToDate.nullable(),
    lastAttemptAt: isoDatetimeToDate.nullable(),
    responseStatus: z.int().nullable(),
    responseBody: z.string().nullable(),
    error: z.string().nullable(),
    createdAt: isoDatetimeToDate,
  })
  .meta({ id: 'WebhookDeliveryDto' });

const WebhookDeliveryPaginationSchema = z
  .object({
    cursor: z.uuid().optional().describe('The nextCursor of the previous page'),
    limit: z.string().regex(/^\d+$/).optional().meta({ default: DEFAULT_PAGE_SIZE }),
  })
  .meta({ id: 'WebhookDeliveryPaginationDto' });

const WebhookDeliveryListResponseSchema = z
  .object({
    items: z.array(WebhookDeliverySchema),
    nextCursor: z.string().nullable(),
  })
  .meta({ id: 'WebhookDeliveryListResponseDto' });

export class WebhookEndpointDto extends createZodDto(WebhookEndpointSchema, { codec: true }) {}
export class WebhookEndpointListResponseDto extends createZodDto(WebhookEndpointListResponseSchema, { codec: true }) {}
export class WebhookEndpointCreateRequestDto extends createZodDto(WebhookEndpointCreateRequestSchema) {}
export class WebhookEndpointUpdateRequestDto extends createZodDto(WebhookEndpointUpdateRequestSchema) {}
export class WebhookEndpointSecretResponseDto extends createZodDto(WebhookEndpointSecretResponseSchema, {
  codec: true,
}) {}
export class WebhookDeliveryPaginationDto extends createZodDto(WebhookDeliveryPaginationSchema) {}
export class WebhookDeliveryDto extends createZodDto(WebhookDeliverySchema, { codec: true }) {}
export class WebhookDeliveryListResponseDto extends createZodDto(WebhookDeliveryListResponseSchema, { codec: true }) {}
