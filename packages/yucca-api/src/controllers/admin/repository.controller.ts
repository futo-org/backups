import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import {
  RepositoryCreateRequestDto,
  RepositoryCreateResponseDto,
  RepositoryGetResponseDto,
  RepositoryListQueryDto,
  RepositoryListResponseDto,
  RepositoryUpdateRequestDto,
  RepositoryUpdateResponseDto,
  RepositoryUrlResponseDto,
} from 'src/dto/admin/repository.dto.js';
import { AuthRoute } from 'src/middleware/adminAuth.guard.js';
import { RepositoryService } from 'src/services/admin/repository.service.js';

@Controller('/repository')
export class RepositoryController {
  constructor(private readonly repository: RepositoryService) {}

  @Get()
  @AuthRoute()
  @ApiOkResponse({ type: RepositoryListResponseDto })
  listRepositories(@Query() query: RepositoryListQueryDto): Promise<RepositoryListResponseDto> {
    return this.repository.list(query);
  }

  @Post()
  @AuthRoute()
  @ApiCreatedResponse({ type: RepositoryCreateResponseDto })
  createRepository(@Body() dto: RepositoryCreateRequestDto): Promise<RepositoryCreateResponseDto> {
    return this.repository.create(dto);
  }

  @Get('/:id')
  @AuthRoute()
  @ApiOkResponse({ type: RepositoryGetResponseDto })
  getRepository(@Param('id') id: string): Promise<RepositoryGetResponseDto> {
    return this.repository.get(id);
  }

  @Post('/:id/url')
  @AuthRoute()
  @ApiCreatedResponse({ type: RepositoryUrlResponseDto })
  repositoryUrl(@Param('id') id: string): Promise<RepositoryUrlResponseDto> {
    return this.repository.url(id);
  }

  @Patch('/:id')
  @AuthRoute()
  @ApiOkResponse({ type: RepositoryUpdateResponseDto })
  updateRepository(
    @Param('id') id: string,
    @Body() dto: RepositoryUpdateRequestDto,
  ): Promise<RepositoryUpdateResponseDto> {
    return this.repository.update(id, dto);
  }

  @Delete('/:id')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteRepository(@Param('id') id: string): Promise<void> {
    return this.repository.delete(id);
  }
}
