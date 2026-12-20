import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { ZodSerializerDto } from 'nestjs-zod';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import { CursorPaginationDto } from 'src/dto/api/pagination.dto.js';
import {
  WebhookDeliveryDto,
  WebhookDeliveryListResponseDto,
  WebhookEndpointCreateRequestDto,
  WebhookEndpointDto,
  WebhookEndpointListResponseDto,
  WebhookEndpointSecretResponseDto,
  WebhookEndpointUpdateRequestDto,
} from 'src/dto/api/webhook.dto.js';
import { ApiTokenScope } from 'src/enum.js';
import { Auth, AuthRoute, RequireScope } from 'src/middleware/auth.guard.js';
import { WebhookEndpointService } from 'src/services/api/webhookEndpoint.service.js';

@Controller('/notifications/webhooks')
export class WebhookController {
  constructor(private readonly webhooks: WebhookEndpointService) {}

  @Get()
  @AuthRoute()
  @RequireScope(ApiTokenScope.NotificationsRead)
  @ApiOkResponse({ type: WebhookEndpointListResponseDto })
  @ZodSerializerDto(WebhookEndpointListResponseDto)
  listWebhookEndpoints(@Auth() auth: AuthDto): Promise<WebhookEndpointListResponseDto> {
    return this.webhooks.list(auth);
  }

  @Post()
  @AuthRoute()
  @RequireScope(ApiTokenScope.NotificationsWrite)
  @ApiCreatedResponse({ type: WebhookEndpointSecretResponseDto })
  @ZodSerializerDto(WebhookEndpointSecretResponseDto)
  createWebhookEndpoint(
    @Auth() auth: AuthDto,
    @Body() dto: WebhookEndpointCreateRequestDto,
  ): Promise<WebhookEndpointSecretResponseDto> {
    return this.webhooks.create(auth, dto);
  }

  @Patch('/:id')
  @AuthRoute()
  @RequireScope(ApiTokenScope.NotificationsWrite)
  @ApiOkResponse({ type: WebhookEndpointDto })
  @ZodSerializerDto(WebhookEndpointDto)
  updateWebhookEndpoint(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: WebhookEndpointUpdateRequestDto,
  ): Promise<WebhookEndpointDto> {
    return this.webhooks.update(auth, id, dto);
  }

  @Delete('/:id')
  @AuthRoute()
  @RequireScope(ApiTokenScope.NotificationsWrite)
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteWebhookEndpoint(@Auth() auth: AuthDto, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.webhooks.delete(auth, id);
  }

  @Post('/:id/rotate-secret')
  @AuthRoute()
  @RequireScope(ApiTokenScope.NotificationsWrite)
  @ApiCreatedResponse({ type: WebhookEndpointSecretResponseDto })
  @ZodSerializerDto(WebhookEndpointSecretResponseDto)
  rotateWebhookEndpointSecret(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<WebhookEndpointSecretResponseDto> {
    return this.webhooks.rotateSecret(auth, id);
  }

  @Post('/:id/test')
  @AuthRoute()
  @RequireScope(ApiTokenScope.NotificationsWrite)
  @ApiCreatedResponse({ type: WebhookDeliveryDto })
  @ZodSerializerDto(WebhookDeliveryDto)
  sendWebhookTest(@Auth() auth: AuthDto, @Param('id', ParseUUIDPipe) id: string): Promise<WebhookDeliveryDto> {
    return this.webhooks.sendTest(auth, id);
  }

  @Get('/:id/deliveries')
  @AuthRoute()
  @RequireScope(ApiTokenScope.NotificationsRead)
  @ApiOkResponse({ type: WebhookDeliveryListResponseDto })
  @ZodSerializerDto(WebhookDeliveryListResponseDto)
  listWebhookDeliveries(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: CursorPaginationDto,
  ): Promise<WebhookDeliveryListResponseDto> {
    return this.webhooks.listDeliveries(auth, id, query);
  }
}
