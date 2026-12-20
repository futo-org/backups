import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse } from '@nestjs/swagger';
import { AuthDto } from 'src/dto/auth.dto.js';
import { Auth, AuthRoute } from 'src/middleware/adminAuth.guard.js';
import {
  ChangeImportLimitDto,
  ImportControlDto,
  ImportDrainDto,
  ImportEmergencyDto,
  ImportLimitDto,
  ImportQueueDto,
  ImportQueueQueryDto,
} from './admin.dto.js';
import { ImportOperations } from './operations.js';

@Controller('/import-operations')
export class ImportAdminController {
  constructor(private operations: ImportOperations) {}
  @Get()
  @AuthRoute()
  @ApiOkResponse({ type: ImportQueueDto })
  getImportQueue(@Query() query: ImportQueueQueryDto) {
    return this.operations.getQueue(query);
  }
  @Get('users/:id')
  @AuthRoute()
  @ApiOkResponse({ type: ImportLimitDto })
  getImportLimit(@Param('id', ParseUUIDPipe) id: string) {
    return this.operations.getLimit(id);
  }
  @Put('users/:id')
  @AuthRoute()
  @ApiOkResponse({ type: ImportLimitDto })
  setImportLimit(@Auth() auth: AuthDto, @Param('id', ParseUUIDPipe) id: string, @Body() data: ChangeImportLimitDto) {
    return this.operations.setLimit(id, auth.sub, data);
  }
  @Post('jobs/:id')
  @AuthRoute()
  @HttpCode(204)
  @ApiNoContentResponse()
  controlImportJob(@Auth() auth: AuthDto, @Param('id', ParseUUIDPipe) id: string, @Body() data: ImportControlDto) {
    return this.operations.control(id, auth.sub, data);
  }
  @Post('stop')
  @AuthRoute()
  @HttpCode(204)
  @ApiNoContentResponse()
  emergencyStopImports(@Auth() auth: AuthDto, @Body() data: ImportEmergencyDto) {
    return this.operations.setQueueMode(auth.sub, 'stop', data.reason);
  }
  @Post('stops/:id/clear')
  @AuthRoute()
  @HttpCode(204)
  @ApiNoContentResponse()
  clearImportStop(@Auth() auth: AuthDto, @Param('id', ParseUUIDPipe) id: string, @Body() data: ImportEmergencyDto) {
    return this.operations.setQueueMode(auth.sub, 'clear', data.reason, id);
  }
  @Put('drain')
  @AuthRoute()
  @HttpCode(204)
  @ApiNoContentResponse()
  drainImportQueue(@Auth() auth: AuthDto, @Body() data: ImportDrainDto) {
    return this.operations.setQueueMode(auth.sub, data.drain ? 'drain' : 'open', data.reason);
  }
}
