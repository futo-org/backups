import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import {
  BillingDomainEntitlementCreateDto,
  BillingEntitlementDto,
  BillingEntitlementListDto,
} from 'src/dto/admin/billing.dto.js';
import { AuthDto } from 'src/dto/auth.dto.js';
import { Auth, AuthRoute } from 'src/middleware/adminAuth.guard.js';
import { BillingEntitlementService } from 'src/services/admin/billingEntitlement.service.js';

@Controller('/billing')
export class BillingController {
  constructor(private readonly billingEntitlements: BillingEntitlementService) {}

  @Get('/entitlements')
  @AuthRoute()
  @ApiOkResponse({ type: BillingEntitlementListDto })
  listBillingEntitlements(): Promise<BillingEntitlementListDto> {
    return this.billingEntitlements.listEntitlements();
  }

  @Post('/entitlements/domains')
  @AuthRoute()
  @ApiCreatedResponse({ type: BillingEntitlementDto })
  addBillingDomainEntitlement(
    @Auth() auth: AuthDto,
    @Body() dto: BillingDomainEntitlementCreateDto,
  ): Promise<BillingEntitlementDto> {
    return this.billingEntitlements.addDomainEntitlement(auth, dto);
  }

  @Post('/entitlements/:id/revoke')
  @AuthRoute()
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: BillingEntitlementDto })
  revokeBillingEntitlement(
    @Auth() auth: AuthDto,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<BillingEntitlementDto> {
    return this.billingEntitlements.revokeEntitlement(auth, id);
  }
}
