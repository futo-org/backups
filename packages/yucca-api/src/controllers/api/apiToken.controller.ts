import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { ZodSerializerDto } from 'nestjs-zod';
import {
  ApiTokenCreateRequestDto,
  ApiTokenCreateResponseDto,
  ApiTokenDto,
  ApiTokenListResponseDto,
  ApiTokenRotateRequestDto,
  ApiTokenUpdateRequestDto,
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

  @Patch('/:id')
  @AuthRoute()
  @ApiOkResponse({ type: ApiTokenDto })
  @ZodSerializerDto(ApiTokenDto)
  updateApiToken(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApiTokenUpdateRequestDto,
  ): Promise<ApiTokenDto> {
    return this.apiTokens.update(auth, id, dto);
  }

  @Post('/:id/rotate')
  @AuthRoute()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ApiTokenCreateResponseDto })
  @ZodSerializerDto(ApiTokenCreateResponseDto)
  rotateApiToken(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApiTokenRotateRequestDto,
  ): Promise<ApiTokenCreateResponseDto> {
    return this.apiTokens.rotate(auth, id, dto);
  }

  @Delete('/:id')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  revokeApiToken(@Auth() auth: AuthDto, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.apiTokens.revoke(auth, id);
  }
}
