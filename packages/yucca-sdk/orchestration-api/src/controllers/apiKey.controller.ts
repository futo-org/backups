import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiParam } from '@nestjs/swagger';
import { ApiKeyCreateRequestDto, ApiKeyCreateResponseDto, ApiKeyListResponseDto } from '../dto/apiKey.dto.js';
import { UUIDParamDto } from '../dto/param.dto.js';
import { SessionOnly } from '../middleware/session.guard.js';
import { ApiKeyService } from '../services/apiKey.service.js';

@Controller('/futo-backups/api-key')
@SessionOnly()
export class ApiKeyController {
  constructor(private readonly service: ApiKeyService) {}

  @Get()
  @ApiOkResponse({ type: ApiKeyListResponseDto })
  @ApiOperation({
    operationId: 'futoBackupsGetApiKeys',
    summary: 'List API keys',
    description: 'List the API keys that can call this API. Requires a signed-in session, not an API key.',
  })
  getApiKeys(): Promise<ApiKeyListResponseDto> {
    return this.service.getApiKeys();
  }

  @Post()
  @ApiCreatedResponse({ type: ApiKeyCreateResponseDto })
  @ApiOperation({
    operationId: 'futoBackupsCreateApiKey',
    summary: 'Create an API key',
    description: 'Create a key with full access to this API. Requires a signed-in session, not an API key.',
  })
  createApiKey(@Body() dto: ApiKeyCreateRequestDto): Promise<ApiKeyCreateResponseDto> {
    return this.service.createApiKey(dto);
  }

  @Delete('/:id')
  @ApiParam({ name: 'id', type: String })
  @ApiOkResponse()
  @ApiOperation({
    operationId: 'futoBackupsRemoveApiKey',
    summary: 'Revoke an API key',
    description: 'Revoke an API key; it stops working immediately. Requires a signed-in session, not an API key.',
  })
  removeApiKey(@Param() { id }: UUIDParamDto): Promise<void> {
    return this.service.removeApiKey(id);
  }
}
