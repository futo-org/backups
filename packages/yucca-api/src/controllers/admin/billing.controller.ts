import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import {
  BillingDomainEntitlementCreateDto,
  BillingEntitlementDto,
  BillingEntitlementListDto,
  BillingOverviewDto,
  BillingPaymentFailureDetailsDto,
} from 'src/dto/admin/billing.dto.js';
import { AuthDto } from 'src/dto/auth.dto.js';
import { Auth, AuthRoute } from 'src/middleware/adminAuth.guard.js';
import { BillingDashboardService } from 'src/services/admin/billingDashboard.service.js';
import { BillingEntitlementService } from 'src/services/admin/billingEntitlement.service.js';

@Controller('/billing')
export class BillingController {
  constructor(
    private readonly billingEntitlements: BillingEntitlementService,
    private readonly billingDashboard: BillingDashboardService,
  ) {}

  @Get('/overview')
  @AuthRoute()
  @ApiOkResponse({ type: BillingOverviewDto })
  getBillingOverview(): Promise<BillingOverviewDto> {
    return this.billingDashboard.getOverview();
  }

  @Get('/payment-failures')
  @AuthRoute()
  @ApiOkResponse({ type: BillingPaymentFailureDetailsDto })
  getBillingPaymentFailureDetails(): Promise<BillingPaymentFailureDetailsDto> {
    return this.billingDashboard.getPaymentFailureDetails();
  }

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
