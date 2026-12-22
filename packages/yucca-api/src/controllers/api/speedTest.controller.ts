import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { ZodSerializerDto } from 'nestjs-zod';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import {
  SpeedTestCreateRequestDto,
  SpeedTestDto,
  SpeedTestListDto,
  SpeedTestRefusalDto,
} from 'src/dto/api/speedTest.dto.js';
import { Auth, AuthRoute, RequireFeature } from 'src/middleware/auth.guard.js';
import { SpeedTestService } from 'src/services/api/speedTest.service.js';
import { speedTestClient } from 'src/utils/request.js';

@ApiTags('speed-tests')
@Controller('/speed-tests')
export class SpeedTestController {
  constructor(private readonly speedTests: SpeedTestService) {}

  @Post()
  @AuthRoute()
  @RequireFeature('speed-test')
  @ApiCreatedResponse({ type: SpeedTestDto })
  @ApiTooManyRequestsResponse({ type: SpeedTestRefusalDto })
  @ZodSerializerDto(SpeedTestDto)
  createSpeedTest(
    @Auth() auth: AuthDto,
    @Body() dto: SpeedTestCreateRequestDto,
    @Req() request: Request,
  ): Promise<SpeedTestDto> {
    return this.speedTests.join(auth, dto, speedTestClient(request));
  }

  @Get()
  @AuthRoute()
  @RequireFeature('speed-test')
  @ApiOkResponse({ type: SpeedTestListDto })
  @ZodSerializerDto(SpeedTestListDto)
  listSpeedTestResults(@Auth() auth: AuthDto): Promise<SpeedTestListDto> {
    return this.speedTests.listResults(auth);
  }

  @Get('/:id')
  @AuthRoute()
  @RequireFeature('speed-test')
  @ApiOkResponse({ type: SpeedTestDto })
  @ZodSerializerDto(SpeedTestDto)
  getSpeedTest(@Auth() auth: AuthDto, @Param('id', ParseUUIDPipe) id: string): Promise<SpeedTestDto> {
    return this.speedTests.poll(auth, id);
  }

  @Delete('/:id')
  @AuthRoute()
  @RequireFeature('speed-test')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  cancelSpeedTest(@Auth() auth: AuthDto, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.speedTests.cancel(auth, id);
  }
}
