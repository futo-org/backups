import { Body, Controller, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { InternalBillingActionDto } from 'src/dto/billing.dto.js';
import { BillingAdminGuard } from 'src/middleware/internal.guard.js';
import { BillingAdminService } from 'src/services/billingAdmin.service.js';

@Controller('/internal/billing')
@UseGuards(BillingAdminGuard)
@ApiExcludeController()
export class BillingInternalController {
  constructor(private readonly admin: BillingAdminService) {}

  @Post('/:id/actions')
  @HttpCode(HttpStatus.OK)
  act(@Param('id', ParseUUIDPipe) id: string, @Body() dto: InternalBillingActionDto) {
    return this.admin.act(id, dto.staffSub, dto.request);
  }
}
