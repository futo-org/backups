import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiQuery } from '@nestjs/swagger';
import { type Request } from 'express';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import {
  RepositoryCreateRequestDto,
  RepositoryCreateResponseDto,
  RepositoryCreateResticUrlDto,
  RepositoryGetResponseDto,
  RepositoryListResponseDto,
  RepositoryUpdateRequestDto,
  RepositoryUpdateResponseDto,
} from 'src/dto/api/repository.dto.js';
import { RepositoryScheduleRequestDto } from 'src/dto/api/repositorySchedule.dto.js';
import { ApiTokenScope } from 'src/enum.js';
import { Auth, AuthRoute, RequireScope } from 'src/middleware/auth.guard.js';
import { TicketAction } from 'src/schema/enum.js';
import { AuthService } from 'src/services/api/auth.service.js';
import { RepositoryService } from 'src/services/api/repository.service.js';

@Controller('/repository')
export class RepositoryController {
  constructor(
    private readonly repository: RepositoryService,
    private readonly auth: AuthService,
  ) {}

  @Post()
  @AuthRoute()
  @RequireScope(ApiTokenScope.RepositoriesWrite)
  @ApiCreatedResponse({ type: RepositoryCreateResponseDto })
  async createRepository(
    @Auth() auth: AuthDto,
    @Body() dto: RepositoryCreateRequestDto,
  ): Promise<RepositoryCreateResponseDto> {
    return {
      repository: await this.repository.create(auth, dto),
    };
  }

  @Get('/:id')
  @AuthRoute()
  @RequireScope(ApiTokenScope.RepositoriesRead)
  @ApiOkResponse({ type: RepositoryGetResponseDto })
  async getRepository(@Auth() auth: AuthDto, @Param('id') id: string): Promise<RepositoryGetResponseDto> {
    return {
      repository: await this.repository.get(auth, id),
    };
  }

  @Get()
  @AuthRoute()
  @RequireScope(ApiTokenScope.RepositoriesRead)
  @ApiOkResponse({ type: RepositoryListResponseDto })
  getRepositories(@Auth() auth: AuthDto): Promise<RepositoryListResponseDto> {
    return this.repository.getAll(auth);
  }

  @Patch('/:id')
  @AuthRoute()
  @RequireScope(ApiTokenScope.RepositoriesWrite)
  @ApiOkResponse({ type: RepositoryUpdateResponseDto })
  updateRepository(
    @Auth() auth: AuthDto,
    @Param('id') id: string,
    @Body() dto: RepositoryUpdateRequestDto,
  ): Promise<RepositoryUpdateResponseDto> {
    return this.repository.update(auth, id, dto);
  }

  @Put('/:id/schedule')
  @AuthRoute()
  @RequireScope(ApiTokenScope.RepositoriesWrite)
  @HttpCode(HttpStatus.NO_CONTENT)
  updateRepositorySchedule(
    @Auth() auth: AuthDto,
    @Param('id') id: string,
    @Body() dto: RepositoryScheduleRequestDto,
  ): Promise<void> {
    return this.repository.updateSchedule(auth, id, dto);
  }

  @Post('/:id/restic')
  @AuthRoute()
  @RequireScope(ApiTokenScope.RepositoriesWrite)
  @ApiCreatedResponse({ type: RepositoryCreateResticUrlDto })
  async createResticUrl(@Auth() auth: AuthDto, @Param('id') id: string): Promise<RepositoryCreateResticUrlDto> {
    return this.repository.createUrl(auth, id);
  }

  @Delete('/:id')
  @ApiQuery({ name: 'ticketId', type: String })
  async deleteRepository(
    @Param('id') repositoryId: string,
    @Query('ticketId') ticketId: string,
    @Req() request: Request,
  ) {
    const ticket = await this.auth.spendTicket(
      TicketAction.DeleteRepository,
      { repositoryId },
      ticketId,
      request.headers,
    );
    return this.repository.delete(ticket, repositoryId);
  }

  @Delete('/:id/worm')
  @ApiQuery({ name: 'ticketId', type: String })
  async disableWorm(@Param('id') repositoryId: string, @Query('ticketId') ticketId: string, @Req() request: Request) {
    const ticket = await this.auth.spendTicket(TicketAction.DisableWorm, { repositoryId }, ticketId, request.headers);
    return this.repository.disableWorm(ticket, repositoryId);
  }
}
