import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import {
  WebhookDeliveryDto,
  WebhookDeliveryListResponseDto,
  WebhookDeliveryPaginationDto,
  WebhookEndpointCreateRequestDto,
  WebhookEndpointDto,
  WebhookEndpointListResponseDto,
  WebhookEndpointSecretResponseDto,
  WebhookEndpointUpdateRequestDto,
} from 'src/dto/api/webhook.dto.js';
import { WebhookEventType } from 'src/enum.js';
import { env } from 'src/env.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { WebhookRepository } from 'src/repositories/webhook.repository.js';
import { WebhookDeliveryStatus, WebhookDisabledReason } from 'src/schema/enum.js';
import { webhookPayload, WebhookService } from 'src/services/webhook.service.js';
import { resolveLimit } from 'src/utils/pagination.js';
import { webhookUrlProblem } from 'src/utils/webhookUrl.js';

export const MAX_WEBHOOK_ENDPOINTS_PER_USER = 10;
export const PREVIOUS_SECRET_GRACE_MS = 24 * 60 * 60 * 1000;

type EndpointRow = Awaited<ReturnType<WebhookRepository['getEndpoints']>>[number];
type DeliveryRow = Awaited<ReturnType<WebhookRepository['recordDelivery']>>;

const toEndpointDto = ({ eventTypes, ...endpoint }: EndpointRow): WebhookEndpointDto => ({
  ...endpoint,
  eventTypes: eventTypes as WebhookEventType[],
  enabled: endpoint.disabledAt === null,
});

const toDeliveryDto = ({ endpointId: _, eventType, payload, ...delivery }: DeliveryRow): WebhookDeliveryDto => ({
  ...delivery,
  eventType: eventType as WebhookEventType,
  payload: payload as Record<string, unknown>,
});

const ensureValidUrl = (url: string) => {
  const problem = webhookUrlProblem(url, env.WEBHOOK_ALLOW_PRIVATE_NETWORKS);
  if (problem) {
    throw new BadRequestException(problem);
  }
};

const enabledChanges = (enabled: boolean | undefined) => {
  if (enabled === undefined) {
    return {};
  }
  return enabled
    ? { disabledAt: null, disabledReason: null, failingSince: null, lastFailedAt: null }
    : { disabledAt: new Date(), disabledReason: WebhookDisabledReason.User };
};

@Injectable()
export class WebhookEndpointService {
  constructor(
    private readonly webhooks: WebhookRepository,
    private readonly webhookService: WebhookService,
    private readonly crypto: CryptoRepository,
  ) {}

  async list(auth: AuthDto): Promise<WebhookEndpointListResponseDto> {
    const endpoints = await this.webhooks.getEndpoints(auth.id);
    return { endpoints: endpoints.map((endpoint) => toEndpointDto(endpoint)) };
  }

  async create(auth: AuthDto, dto: WebhookEndpointCreateRequestDto): Promise<WebhookEndpointSecretResponseDto> {
    ensureValidUrl(dto.url);

    const secret = this.newSecret();
    const endpoint = await this.webhooks.createWithinLimit(
      { userId: auth.id, url: dto.url, description: dto.description, eventTypes: dto.eventTypes, secret },
      MAX_WEBHOOK_ENDPOINTS_PER_USER,
    );
    if (!endpoint) {
      throw new BadRequestException(`An account can have at most ${MAX_WEBHOOK_ENDPOINTS_PER_USER} webhook endpoints`);
    }

    return { endpoint: toEndpointDto(endpoint), secret };
  }

  async update(auth: AuthDto, id: string, { enabled, ...dto }: WebhookEndpointUpdateRequestDto) {
    if (dto.url !== undefined) {
      ensureValidUrl(dto.url);
    }

    const endpoint = await this.webhooks.updateOwned(auth.id, id, { ...dto, ...enabledChanges(enabled) });
    if (!endpoint) {
      throw new NotFoundException(`No webhook endpoint with id ${id}`);
    }
    return toEndpointDto(endpoint);
  }

  async delete(auth: AuthDto, id: string): Promise<void> {
    if (!(await this.webhooks.deleteOwned(auth.id, id))) {
      throw new NotFoundException(`No webhook endpoint with id ${id}`);
    }
  }

  async rotateSecret(auth: AuthDto, id: string): Promise<WebhookEndpointSecretResponseDto> {
    const secret = this.newSecret();
    const endpoint = await this.webhooks.rotateSecret(
      auth.id,
      id,
      secret,
      new Date(Date.now() + PREVIOUS_SECRET_GRACE_MS),
    );
    if (!endpoint) {
      throw new NotFoundException(`No webhook endpoint with id ${id}`);
    }
    return { endpoint: toEndpointDto(endpoint), secret };
  }

  async sendTest(auth: AuthDto, id: string): Promise<WebhookDeliveryDto> {
    const endpoint = await this.getOwned(auth, id);

    const message = {
      messageId: this.webhookService.newMessageId(),
      eventType: WebhookEventType.Test,
      payload: webhookPayload(WebhookEventType.Test, new Date(), { endpointId: endpoint.id }),
    };
    const outcome = await this.webhookService.send(endpoint, message.messageId, message.payload);
    const delivery = await this.webhooks.recordDelivery(endpoint.id, message, {
      ...outcome,
      status: outcome.ok ? WebhookDeliveryStatus.Succeeded : WebhookDeliveryStatus.Failed,
      nextAttemptAt: null,
    });
    if (outcome.ok) {
      await this.webhooks.markHealthy(endpoint.id);
    }

    return toDeliveryDto(delivery);
  }

  async listDeliveries(
    auth: AuthDto,
    id: string,
    query: WebhookDeliveryPaginationDto,
  ): Promise<WebhookDeliveryListResponseDto> {
    await this.getOwned(auth, id);
    const page = await this.webhooks.getDeliveries({
      endpointId: id,
      cursor: query.cursor,
      limit: resolveLimit(query.limit),
    });
    return { ...page, items: page.items.map((delivery) => toDeliveryDto(delivery)) };
  }

  private async getOwned(auth: AuthDto, id: string) {
    const endpoint = await this.webhooks.getOwnedEndpoint(auth.id, id);
    if (!endpoint) {
      throw new NotFoundException(`No webhook endpoint with id ${id}`);
    }
    return endpoint;
  }

  private newSecret() {
    return `whsec_${this.crypto.randomBase64(32)}`;
  }
}
