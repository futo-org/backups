import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { ColumboInvestigateRequestDto, ColumboInvestigationDto } from 'src/dto/admin/columbo.dto.js';
import { AuthRoute } from 'src/middleware/adminAuth.guard.js';
import { ColumboService } from 'src/services/admin/columbo.service.js';

@Controller('/columbo')
export class ColumboController {
  constructor(private readonly columbo: ColumboService) {}

  @Post('/investigations')
  @AuthRoute()
  @ApiCreatedResponse({ type: ColumboInvestigationDto })
  startInvestigation(@Body() dto: ColumboInvestigateRequestDto): Promise<ColumboInvestigationDto> {
    return this.columbo.startInvestigation(dto);
  }

  @Get('/investigations/:id')
  @AuthRoute()
  @ApiOkResponse({ type: ColumboInvestigationDto })
  getInvestigation(@Param('id') id: string): Promise<ColumboInvestigationDto> {
    return this.columbo.getInvestigation(id);
  }
}
