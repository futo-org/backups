import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { StatsResponseDto } from 'src/dto/stats.dto.js';
import { AuthRoute } from 'src/middleware/auth.guard.js';
import { StatsService } from 'src/services/stats.service.js';

@Controller('/stats')
export class StatsController {
  constructor(private readonly stats: StatsService) {}

  @Get()
  @AuthRoute()
  @ApiOkResponse({ type: StatsResponseDto })
  getStats(): Promise<StatsResponseDto> {
    return this.stats.get();
  }
}
