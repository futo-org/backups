import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import {
  RepositoryMetricsHistoryListResponseDto,
  SubmitBackupEndRequestDto,
  SubmitStructuredLogRequestDto,
  SubmitUpdateSizeRequestDto,
} from 'src/dto/api/metrics.dto.js';
import { CursorPaginationDto } from 'src/dto/api/pagination.dto.js';
import { ApiTokenScope } from 'src/enum.js';
import { Auth, AuthRoute, RequireScope } from 'src/middleware/auth.guard.js';
import { MetricsService } from 'src/services/api/metrics.service.js';

@ApiTags('metrics')
@Controller('/metrics')
export class MetricsController {
  constructor(private readonly metrics: MetricsService) {}

  @Post('/submit/:repositoryId/backup/start')
  @AuthRoute()
  @RequireScope(ApiTokenScope.MetricsWrite)
  @HttpCode(HttpStatus.NO_CONTENT)
  submitMetricBackupStart(@Auth() auth: AuthDto, @Param('repositoryId') repositoryId: string): Promise<void> {
    return this.metrics.submitBackupStart(auth, repositoryId);
  }

  @Post('/submit/:repositoryId/backup/end')
  @AuthRoute()
  @RequireScope(ApiTokenScope.MetricsWrite)
  @HttpCode(HttpStatus.NO_CONTENT)
  submitMetricBackupEnd(
    @Auth() auth: AuthDto,
    @Param('repositoryId') repositoryId: string,
    @Body() dto: SubmitBackupEndRequestDto,
  ): Promise<void> {
    return this.metrics.submitBackupEnd(auth, repositoryId, dto);
  }

  @Patch('/submit/:repositoryId/size')
  @AuthRoute()
  @RequireScope(ApiTokenScope.MetricsWrite)
  @HttpCode(HttpStatus.NO_CONTENT)
  submitMetricRepositorySize(
    @Auth() auth: AuthDto,
    @Param('repositoryId') repositoryId: string,
    @Body() dto: SubmitUpdateSizeRequestDto,
  ): Promise<void> {
    return this.metrics.submitRepositorySize(auth, repositoryId, dto);
  }

  @Post('/submit/log')
  @AuthRoute()
  @RequireScope(ApiTokenScope.MetricsWrite)
  @HttpCode(HttpStatus.NO_CONTENT)
  submitStructuredLog(@Auth() auth: AuthDto, @Body() dto: SubmitStructuredLogRequestDto) {
    this.metrics.submitStructuredLog(auth, dto);
  }

  @Get('/:repositoryId/history')
  @AuthRoute()
  @RequireScope(ApiTokenScope.RepositoriesRead)
  @ApiOkResponse({ type: RepositoryMetricsHistoryListResponseDto })
  listMetricsHistory(
    @Auth() auth: AuthDto,
    @Param('repositoryId') repositoryId: string,
    @Query() query: CursorPaginationDto,
  ): Promise<RepositoryMetricsHistoryListResponseDto> {
    return this.metrics.listHistory(auth, repositoryId, query);
  }
}
