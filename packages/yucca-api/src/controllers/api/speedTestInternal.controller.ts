import { Body, Controller, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SpeedTestFinishRequestDto, SpeedTestStartRequestDto } from 'src/dto/api/speedTest.dto.js';
import { InternalGuard } from 'src/middleware/internal.guard.js';
import { SpeedTestService } from 'src/services/api/speedTest.service.js';

@Controller('/internal/speed-tests')
@UseGuards(InternalGuard)
@ApiExcludeController()
export class SpeedTestInternalController {
  constructor(private readonly speedTests: SpeedTestService) {}

  @Post('/:id/start')
  @HttpCode(HttpStatus.OK)
  startSpeedTest(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SpeedTestStartRequestDto,
  ): Promise<{ leaseMs: number }> {
    return this.speedTests.start(id, dto.direction);
  }

  @Post('/:id/finish')
  @HttpCode(HttpStatus.NO_CONTENT)
  finishSpeedTest(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SpeedTestFinishRequestDto): Promise<void> {
    return this.speedTests.finish(id, dto);
  }
}
