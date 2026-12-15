import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiParam } from '@nestjs/swagger';
import {
  BackendDeleteRequestDto,
  BackendReferencesResponseDto,
  BackendResponseDto,
  BackendsResponseDto,
  BackendUsageResponseDto,
  BillingDto,
  CreateLocalBackendRequestDto,
} from '../dto/backend.dto.js';
import { UUIDParamDto } from '../dto/param.dto.js';
import { type SessionRequest } from '../middleware/session.guard.js';
import { BackendService } from '../services/backend.service.js';

@Controller('/futo-backups/backend')
export class BackendController {
  constructor(private readonly service: BackendService) {}

  @Get()
  @ApiOkResponse({ type: BackendsResponseDto })
  @ApiOperation({
    operationId: 'futoBackupsGetBackends',
    summary: 'List backends',
    description: 'List the storage backends configured on this server.',
  })
  getBackends(): Promise<BackendsResponseDto> {
    return this.service.getBackends();
  }

  @Get('usage')
  @ApiOkResponse({ type: BackendUsageResponseDto })
  @ApiOperation({
    operationId: 'futoBackupsGetUsage',
    summary: 'Get billable usage',
    description: 'Get the storage billed across the connected FUTO Backups account.',
  })
  getUsage(): Promise<BackendUsageResponseDto> {
    return this.service.getUsage();
  }

  @Get('billing')
  @ApiOkResponse({ type: BillingDto })
  @ApiOperation({
    operationId: 'futoBackupsGetBilling',
    summary: 'Get billing',
    description:
      'Get the subscription, current estimate and statements of the connected FUTO Backups account. Fails with 404 when no account is connected.',
  })
  getBilling(): Promise<BillingDto> {
    return this.service.getBilling();
  }

  @Post('local')
  @ApiCreatedResponse({ type: BackendResponseDto })
  @ApiOperation({
    operationId: 'futoBackupsCreateLocalBackend',
    summary: 'Create a local backend',
    description: 'Add a storage backend that writes to a local path on this server.',
  })
  createLocalBackend(@Body() dto: CreateLocalBackendRequestDto): Promise<BackendResponseDto> {
    return this.service.createLocalBackend(dto);
  }

  @Get('/:id/references')
  @ApiParam({ name: 'id', type: String })
  @ApiOkResponse({ type: BackendReferencesResponseDto })
  @ApiOperation({
    operationId: 'futoBackupsGetBackendReferences',
    summary: 'List what uses a backend',
    description: 'List the repositories and backup schedules that would be affected by removing a backend.',
  })
  getBackendReferences(@Param() { id }: UUIDParamDto): Promise<BackendReferencesResponseDto> {
    return this.service.getBackendReferences(id);
  }

  @Delete('/:id')
  @HttpCode(204)
  @ApiParam({ name: 'id', type: String })
  @ApiNoContentResponse()
  @ApiOperation({
    operationId: 'futoBackupsDeleteBackend',
    summary: 'Remove a backend',
    description:
      'Remove a storage backend and the repositories this server stores on it. Repository data on the backend is kept unless deleteData is set. Fails with 409 while a backup schedule still includes one of its repositories, unless detachSchedules is set.',
  })
  deleteBackend(
    @Param() { id }: UUIDParamDto,
    @Body() dto: BackendDeleteRequestDto,
    @Req() request: SessionRequest,
  ): Promise<void> {
    return this.service.deleteBackend(id, dto, request.session);
  }
}
