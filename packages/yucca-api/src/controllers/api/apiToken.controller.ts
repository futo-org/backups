import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { ZodSerializerDto } from 'nestjs-zod';
import {
  ApiTokenCreateRequestDto,
  ApiTokenCreateResponseDto,
  ApiTokenListResponseDto,
} from 'src/dto/api/apiToken.dto.js';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import { Auth, AuthRoute } from 'src/middleware/auth.guard.js';
import { ApiTokenService } from 'src/services/api/apiToken.service.js';

@Controller('/api-tokens')
export class ApiTokenController {
  constructor(private readonly apiTokens: ApiTokenService) {}

  @Get()
  @AuthRoute()
  @ApiOkResponse({ type: ApiTokenListResponseDto })
  @ZodSerializerDto(ApiTokenListResponseDto)
  listApiTokens(@Auth() auth: AuthDto): Promise<ApiTokenListResponseDto> {
    return this.apiTokens.list(auth);
  }

  @Post()
  @AuthRoute()
  @ApiCreatedResponse({ type: ApiTokenCreateResponseDto })
  @ZodSerializerDto(ApiTokenCreateResponseDto)
  createApiToken(@Auth() auth: AuthDto, @Body() dto: ApiTokenCreateRequestDto): Promise<ApiTokenCreateResponseDto> {
    return this.apiTokens.create(auth, dto);
  }

  @Delete('/:id')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  revokeApiToken(@Auth() auth: AuthDto, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.apiTokens.revoke(auth, id);
  }
}
