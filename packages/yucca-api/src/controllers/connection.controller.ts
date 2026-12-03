import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { ZodSerializerDto } from 'nestjs-zod';
import { AuthDto } from 'src/dto/auth.dto.js';
import {
  ConnectionAdoptRequestDto,
  ConnectionCreateRequestDto,
  ConnectionDeleteQueryDto,
  ConnectionListResponseDto,
  ConnectionResponseDto,
  ConnectionUpdateRequestDto,
} from 'src/dto/connection.dto.js';
import { Auth, AuthRoute } from 'src/middleware/auth.guard.js';
import { ConnectionService } from 'src/services/connection.service.js';

@Controller('/connections')
export class ConnectionController {
  constructor(private readonly connections: ConnectionService) {}

  @Get()
  @AuthRoute()
  @ApiOkResponse({ type: ConnectionListResponseDto })
  @ZodSerializerDto(ConnectionListResponseDto)
  listConnections(@Auth() auth: AuthDto): Promise<ConnectionListResponseDto> {
    return this.connections.list(auth);
  }

  @Post()
  @AuthRoute()
  @ApiCreatedResponse({ type: ConnectionResponseDto })
  createConnection(@Auth() auth: AuthDto, @Body() dto: ConnectionCreateRequestDto): Promise<ConnectionResponseDto> {
    return this.connections.create(auth, dto);
  }

  @Patch('/:id')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  async updateConnection(
    @Auth() auth: AuthDto,
    @Param('id') id: string,
    @Body() dto: ConnectionUpdateRequestDto,
  ): Promise<void> {
    await this.connections.update(auth, id, dto);
  }

  @Delete('/:id')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteConnection(
    @Auth() auth: AuthDto,
    @Param('id') id: string,
    @Query() { force }: ConnectionDeleteQueryDto,
  ): Promise<void> {
    return this.connections.delete(auth, id, force ?? false);
  }

  @Post('/:id/adopt')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  adoptRepositories(
    @Auth() auth: AuthDto,
    @Param('id') id: string,
    @Body() dto: ConnectionAdoptRequestDto,
  ): Promise<void> {
    return this.connections.adopt(auth, id, dto);
  }
}
