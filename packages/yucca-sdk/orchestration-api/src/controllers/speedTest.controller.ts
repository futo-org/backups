import { Controller, Delete, Get, HttpCode, Param, Post, Query, StreamableFile } from '@nestjs/common';
import { ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiParam } from '@nestjs/swagger';
import { UUIDParamDto } from '../dto/param.dto.js';
import {
  SpeedTestDto,
  SpeedTestImageRequestDto,
  SpeedTestListResponseDto,
  SpeedTestStatusResponseDto,
} from '../dto/speedTest.dto.js';
import { SpeedTestService } from '../services/speedTest.service.js';

@Controller('/futo-backups/speed-test')
export class SpeedTestController {
  constructor(private readonly service: SpeedTestService) {}

  @Get()
  @ApiOkResponse({ type: SpeedTestStatusResponseDto })
  @ApiOperation({
    operationId: 'futoBackupsGetSpeedTest',
    summary: 'Get the current speed test',
    description: 'Retrieve whether a connection speed test can run now, and how the current one is doing.',
  })
  getSpeedTest(): Promise<SpeedTestStatusResponseDto> {
    return this.service.getStatus();
  }

  @Post()
  @ApiCreatedResponse({ type: SpeedTestDto })
  @ApiOperation({
    operationId: 'futoBackupsStartSpeedTest',
    summary: 'Start a speed test',
    description:
      'Join the queue for a connection speed test to FUTO Backups. Fails with 409 while a backup or restore is queued or running.',
  })
  startSpeedTest(): Promise<SpeedTestDto> {
    return this.service.start();
  }

  @Delete()
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiOperation({
    operationId: 'futoBackupsCancelSpeedTest',
    summary: 'Cancel the current speed test',
    description: 'Leave the queue, or stop the connection speed test that is running.',
  })
  cancelSpeedTest(): Promise<void> {
    return this.service.cancel();
  }

  @Get('/results')
  @ApiOkResponse({ type: SpeedTestListResponseDto })
  @ApiOperation({
    operationId: 'futoBackupsGetSpeedTestResults',
    summary: 'List speed test results',
    description: 'List the results FUTO Backups saved for this installation, newest first.',
  })
  getSpeedTestResults(): Promise<SpeedTestListResponseDto> {
    return this.service.getResults();
  }

  @Get('/results/:id/image')
  @ApiParam({ name: 'id', type: String })
  @ApiOkResponse({ content: { 'image/png': { schema: { type: 'string', format: 'binary' } } } })
  @ApiOperation({
    operationId: 'futoBackupsGetSpeedTestImage',
    summary: 'Get a speed test image',
    description: 'Draw a saved result as an image to share. Only manual tests that measured both directions have one.',
  })
  async getSpeedTestImage(
    @Param() { id }: UUIDParamDto,
    @Query() { theme }: SpeedTestImageRequestDto,
  ): Promise<StreamableFile> {
    const image = await this.service.getImage(id, theme);
    return new StreamableFile(image, { type: 'image/png', length: image.length });
  }
}
