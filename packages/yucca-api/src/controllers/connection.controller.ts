import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiQuery } from '@nestjs/swagger';
import { type Request } from 'express';
import { ZodSerializerDto } from 'nestjs-zod';
import { AuthDto } from 'src/dto/auth.dto.js';
import {
  ConnectionAdoptRequestDto,
  ConnectionAdoptResponseDto,
  ConnectionCreateRequestDto,
  ConnectionDeleteQueryDto,
  ConnectionListResponseDto,
  ConnectionResponseDto,
  ConnectionUpdateRequestDto,
} from 'src/dto/connection.dto.js';
import { TicketAction } from 'src/enum.js';
import { Auth, AuthRoute } from 'src/middleware/auth.guard.js';
import { AuthService } from 'src/services/auth.service.js';
import { ConnectionService } from 'src/services/connection.service.js';

@Controller('/connections')
export class ConnectionController {
  constructor(
    private readonly connections: ConnectionService,
    private readonly auth: AuthService,
  ) {}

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
    @Query() query: ConnectionDeleteQueryDto,
  ): Promise<void> {
    return this.connections.delete(auth, id, query);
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
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ConnectionAdoptResponseDto })
  adoptRepositories(
    @Auth() auth: AuthDto,
    @Param('id') id: string,
    @Body() dto: ConnectionAdoptRequestDto,
  ): Promise<ConnectionAdoptResponseDto> {
    return this.connections.adopt(auth, id, dto);
  }
}
