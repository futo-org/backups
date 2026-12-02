import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiParam } from '@nestjs/swagger';
import { UUIDParamDto } from '../dto/param.dto.js';
import {
  ResticEndpointCreateRequestDto,
  ResticEndpointListResponseDto,
  ResticEndpointRepositoryListResponseDto,
  ResticEndpointSecretResponseDto,
} from '../dto/resticEndpoint.dto.js';
import { ResticEndpointService } from '../services/resticEndpoint.service.js';

@Controller('/futo-backups/restic-endpoint')
export class ResticEndpointController {
  constructor(private readonly service: ResticEndpointService) {}

  @Get()
  @ApiOkResponse({ type: ResticEndpointListResponseDto })
  @ApiOperation({
    operationId: 'futoBackupsGetResticEndpoints',
    summary: 'List restic endpoints',
    description: 'List the restic endpoints external restic clients can back up to through this instance.',
  })
  getResticEndpoints(): Promise<ResticEndpointListResponseDto> {
    return this.service.getEndpoints();
  }

  @Get('/repositories')
  @ApiOkResponse({ type: ResticEndpointRepositoryListResponseDto })
  @ApiOperation({
    operationId: 'futoBackupsGetResticEndpointRepositories',
    summary: 'List repositories a restic endpoint can serve',
    description:
      'List the existing repositories in the FUTO Backups account a new restic endpoint can serve, for example to restore from one. Repositories used by the backups of this instance and repositories already served by an endpoint are left out.',
  })
  getResticEndpointRepositories(): Promise<ResticEndpointRepositoryListResponseDto> {
    return this.service.getAttachableRepositories();
  }

  @Post()
  @ApiCreatedResponse({ type: ResticEndpointSecretResponseDto })
  @ApiOperation({
    operationId: 'futoBackupsCreateResticEndpoint',
    summary: 'Create a restic endpoint',
    description:
      'Create a credential external restic clients use to reach a FUTO Backups repository: a new one, or an existing one given as repositoryId.',
  })
  createResticEndpoint(@Body() dto: ResticEndpointCreateRequestDto): Promise<ResticEndpointSecretResponseDto> {
    return this.service.createEndpoint(dto);
  }

  @Post('/:id/secret')
  @ApiParam({ name: 'id', type: String })
  @ApiCreatedResponse({ type: ResticEndpointSecretResponseDto })
  @ApiOperation({
    operationId: 'futoBackupsRotateResticEndpointSecret',
    summary: 'Rotate a restic endpoint secret',
    description: 'Replace the secret of a restic endpoint; the previous secret stops working immediately.',
  })
  rotateResticEndpointSecret(@Param() { id }: UUIDParamDto): Promise<ResticEndpointSecretResponseDto> {
    return this.service.rotateSecret(id);
  }

  @Delete('/:id')
  @ApiParam({ name: 'id', type: String })
  @ApiOkResponse()
  @ApiOperation({
    operationId: 'futoBackupsRemoveResticEndpoint',
    summary: 'Delete a restic endpoint',
    description: 'Revoke a restic endpoint. Its repository and data are kept on FUTO Backups.',
  })
  removeResticEndpoint(@Param() { id }: UUIDParamDto): Promise<void> {
    return this.service.removeEndpoint(id);
  }
}
