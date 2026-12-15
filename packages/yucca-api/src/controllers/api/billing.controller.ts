import { FeatureFlags } from '@common/server';
import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, type RawBodyRequest } from '@nestjs/common';
import { ApiCreatedResponse, ApiExcludeEndpoint, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type Request } from 'express';
import { ZodSerializerDto } from 'nestjs-zod';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import {
  BillingCheckoutDto,
  BillingCheckoutRequestDto,
  BillingCountriesDto,
  BillingDto,
  BillingPaymentDto,
  BillingPaymentFinishRequestDto,
  BillingPaymentMethodDto,
  BillingPaymentMethodFinishRequestDto,
  BillingPaymentMethodReplaceRequestDto,
  BillingPaymentMethodResultDto,
  BillingPaymentRequestDto,
  BillingRedirectDto,
  BillingUsageDto,
} from 'src/dto/billing.dto.js';
import { Auth, AuthRoute, RequireFeature } from 'src/middleware/auth.guard.js';
import { BillingCheckoutService } from 'src/services/api/billingCheckout.service.js';
import { BillingService } from 'src/services/billing.service.js';
import { BillingSubscriptionService } from 'src/services/billingSubscription.service.js';

const contextOf = (request: Request) => {
  const gatewayPeer = request.get('x-forwarded-for')?.split(',').at(-1)?.trim();

  return { ipAddress: gatewayPeer || request.ip || null };
};

@ApiTags('billing')
@Controller('/billing')
export class BillingController {
  constructor(
    private readonly billing: BillingService,
    private readonly checkouts: BillingCheckoutService,
    private readonly subscriptions: BillingSubscriptionService,
  ) {}

  @Get()
  @AuthRoute()
  @ApiOkResponse({ type: BillingDto })
  @ZodSerializerDto(BillingDto)
  getBilling(@Auth() auth: AuthDto): Promise<BillingDto> {
    return this.billing.getStatus(auth.id);
  }

  @Get('/usage')
  @AuthRoute()
  @RequireFeature(FeatureFlags.billing.key)
  @ApiOkResponse({ type: BillingUsageDto })
  @ZodSerializerDto(BillingUsageDto)
  getBillingUsage(@Auth() auth: AuthDto): Promise<BillingUsageDto> {
    return this.billing.getUsage(auth.id);
  }

  @Get('/countries')
  @AuthRoute()
  @RequireFeature(FeatureFlags.billing.key)
  @ApiOkResponse({ type: BillingCountriesDto })
  getBillingCountries(): BillingCountriesDto {
    return this.checkouts.getCountries();
  }

  @Post('/checkout')
  @AuthRoute()
  @RequireFeature(FeatureFlags.billing.key)
  @ApiCreatedResponse({ type: BillingCheckoutDto })
  startBillingCheckout(@Auth() auth: AuthDto, @Body() dto: BillingCheckoutRequestDto): Promise<BillingCheckoutDto> {
    return this.checkouts.startCheckout(auth.id, dto);
  }

  @Post('/subscription')
  @AuthRoute()
  @RequireFeature(FeatureFlags.billing.key)
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: BillingPaymentDto })
  createBillingSubscription(
    @Auth() auth: AuthDto,
    @Body() dto: BillingPaymentRequestDto,
    @Req() request: Request,
  ): Promise<BillingPaymentDto> {
    return this.checkouts.pay(auth.id, dto, contextOf(request));
  }

  @Post('/subscription/confirm')
  @AuthRoute()
  @RequireFeature(FeatureFlags.billing.key)
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: BillingPaymentDto })
  confirmBillingSubscription(
    @Auth() auth: AuthDto,
    @Body() dto: BillingPaymentFinishRequestDto,
  ): Promise<BillingPaymentDto> {
    return this.checkouts.finishPayment(auth.id, dto);
  }

  @Post('/portal')
  @AuthRoute()
  @RequireFeature(FeatureFlags.billing.key)
  @ApiCreatedResponse({ type: BillingRedirectDto })
  openBillingPortal(@Auth() auth: AuthDto): Promise<BillingRedirectDto> {
    return this.checkouts.createManagementUrl(auth.id);
  }

  @Post('/payment-method/start')
  @AuthRoute()
  @RequireFeature(FeatureFlags.billing.key)
  @ApiCreatedResponse({ type: BillingPaymentMethodDto })
  startBillingPaymentMethod(@Auth() auth: AuthDto): Promise<BillingPaymentMethodDto> {
    return this.checkouts.startPaymentMethod(auth.id);
  }

  @Post('/payment-method/replace')
  @AuthRoute()
  @RequireFeature(FeatureFlags.billing.key)
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: BillingPaymentMethodResultDto })
  replaceBillingPaymentMethod(
    @Auth() auth: AuthDto,
    @Body() dto: BillingPaymentMethodReplaceRequestDto,
    @Req() request: Request,
  ): Promise<BillingPaymentMethodResultDto> {
    return this.checkouts.replacePaymentMethod(auth.id, dto.confirmationToken, contextOf(request));
  }

  @Post('/payment-method/finish')
  @AuthRoute()
  @RequireFeature(FeatureFlags.billing.key)
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: BillingPaymentMethodResultDto })
  finishBillingPaymentMethod(
    @Auth() auth: AuthDto,
    @Body() dto: BillingPaymentMethodFinishRequestDto,
  ): Promise<BillingPaymentMethodResultDto> {
    return this.checkouts.finishPaymentMethod(auth.id, dto.setupIntent);
  }

  @Post('/payment/retry')
  @AuthRoute()
  @RequireFeature(FeatureFlags.billing.key)
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: BillingDto })
  @ZodSerializerDto(BillingDto)
  retryBillingPayment(@Auth() auth: AuthDto): Promise<BillingDto> {
    return this.checkouts.retryPayment(auth.id);
  }

  @Post('/subscription/cancel')
  @AuthRoute()
  @RequireFeature(FeatureFlags.billing.key)
  @HttpCode(HttpStatus.NO_CONTENT)
  async cancelBillingSubscription(@Auth() auth: AuthDto): Promise<void> {
    await this.subscriptions.cancel(auth.id);
  }

  @Post('/subscription/resume')
  @AuthRoute()
  @RequireFeature(FeatureFlags.billing.key)
  @HttpCode(HttpStatus.NO_CONTENT)
  async resumeBillingSubscription(@Auth() auth: AuthDto): Promise<void> {
    await this.subscriptions.keep(auth.id);
  }

  @Post('/stripe-webhook')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiExcludeEndpoint()
  async receiveStripeWebhook(@Req() request: RawBodyRequest<Request>): Promise<void> {
    await this.subscriptions.handleProviderEvent(request.rawBody, request.headers);
  }
}
