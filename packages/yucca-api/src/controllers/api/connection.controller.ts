import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiQuery } from '@nestjs/swagger';
import { type Request } from 'express';
import { ZodSerializerDto } from 'nestjs-zod';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import {
  ConnectionAdoptRequestDto,
  ConnectionCreateRequestDto,
  ConnectionDeleteQueryDto,
  ConnectionListResponseDto,
  ConnectionResponseDto,
  ConnectionUpdateRequestDto,
} from 'src/dto/api/connection.dto.js';
import { ApiTokenScope } from 'src/enum.js';
import { Auth, AuthRoute, RequireScope } from 'src/middleware/auth.guard.js';
import { TicketAction } from 'src/schema/enum.js';
import { AuthService } from 'src/services/api/auth.service.js';
import { ConnectionService } from 'src/services/api/connection.service.js';

@Controller('/connections')
export class ConnectionController {
  constructor(
    private readonly connections: ConnectionService,
    private readonly auth: AuthService,
  ) {}

  @Get()
  @AuthRoute()
  @RequireScope(ApiTokenScope.ConnectionsRead)
  @ApiOkResponse({ type: ConnectionListResponseDto })
  @ZodSerializerDto(ConnectionListResponseDto)
  listConnections(@Auth() auth: AuthDto): Promise<ConnectionListResponseDto> {
    return this.connections.list(auth);
  }

  @Post()
  @AuthRoute()
  @RequireScope(ApiTokenScope.ConnectionsWrite)
  @ApiCreatedResponse({ type: ConnectionResponseDto })
  createConnection(@Auth() auth: AuthDto, @Body() dto: ConnectionCreateRequestDto): Promise<ConnectionResponseDto> {
    return this.connections.create(auth, dto);
  }

  @Patch('/:id')
  @AuthRoute()
  @RequireScope(ApiTokenScope.ConnectionsWrite)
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
  @RequireScope(ApiTokenScope.ConnectionsWrite)
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteConnection(
    @Auth() auth: AuthDto,
    @Param('id') id: string,
    @Query() { force }: ConnectionDeleteQueryDto,
  ): Promise<void> {
    return this.connections.delete(auth, id, force ?? false);
  }

  @Delete('/:id/with-backups')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiQuery({ name: 'ticketId', type: String })
  async deleteConnectionWithBackups(
    @Param('id') connectionId: string,
    @Query('ticketId') ticketId: string,
    @Req() request: Request,
  ): Promise<void> {
    const ticket = await this.auth.spendTicket(
      TicketAction.DeleteConnection,
      { connectionId },
      ticketId,
      request.headers,
    );
    await this.connections.deleteWithRepositories(ticket, connectionId);
  }

  @Post('/:id/adopt')
  @AuthRoute()
  @RequireScope(ApiTokenScope.ConnectionsWrite)
  @HttpCode(HttpStatus.NO_CONTENT)
  adoptRepositories(
    @Auth() auth: AuthDto,
    @Param('id') id: string,
    @Body() dto: ConnectionAdoptRequestDto,
  ): Promise<void> {
    return this.connections.adopt(auth, id, dto);
  }
}
