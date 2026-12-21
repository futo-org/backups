import { FeatureFlags } from '@common/server';
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  type RawBodyRequest,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiExcludeEndpoint, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { type Request, type Response } from 'express';
import { ZodSerializerDto } from 'nestjs-zod';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import {
  BillingCheckoutDto,
  BillingCheckoutRequestDto,
  BillingCountriesDto,
  BillingDto,
  BillingIpConfirmationQueryDto,
  BillingPaymentDto,
  BillingPaymentFinishRequestDto,
  BillingPaymentMethodDto,
  BillingPaymentMethodFinishRequestDto,
  BillingPaymentMethodReplaceRequestDto,
  BillingPaymentMethodResultDto,
  BillingPaymentRequestDto,
  BillingPricingDto,
  BillingRedirectDto,
  BillingUsageDto,
} from 'src/dto/billing.dto.js';
import { ApiTokenScope } from 'src/enum.js';
import { Auth, AuthRoute, RequireFeature, RequireScope } from 'src/middleware/auth.guard.js';
import { BillingCheckoutService } from 'src/services/api/billingCheckout.service.js';
import { BillingService } from 'src/services/billing.service.js';
import { BillingSubscriptionService } from 'src/services/billingSubscription.service.js';
import { requestIp } from 'src/utils/request.js';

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
  @RequireScope(ApiTokenScope.BillingRead)
  @ApiOkResponse({ type: BillingDto })
  @ZodSerializerDto(BillingDto)
  getBilling(@Auth() auth: AuthDto): Promise<BillingDto> {
    return this.billing.getStatus(auth.id);
  }

  @Get('/pricing')
  @ApiOkResponse({ type: BillingPricingDto })
  @ZodSerializerDto(BillingPricingDto)
  async getBillingPricing(@Res({ passthrough: true }) response: Response): Promise<BillingPricingDto> {
    const pricing = await this.billing.getPricing();
    const isPriced = pricing.pricePerTerabyteMonth !== null && pricing.currency !== null;
    response.setHeader('Cache-Control', isPriced ? 'public, max-age=300' : 'no-store');
    return pricing;
  }

  @Get('/usage')
  @AuthRoute()
  @RequireScope(ApiTokenScope.BillingRead)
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
    return this.checkouts.startCheckout(auth, dto);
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
    return this.checkouts.pay(auth, dto, requestIp(request));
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
    return this.checkouts.startPaymentMethod(auth);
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
    return this.checkouts.replacePaymentMethod(auth, dto.confirmationToken, requestIp(request));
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

  @Post('/ip-confirmation')
  @Header('Access-Control-Allow-Origin', '*')
  @HttpCode(HttpStatus.NO_CONTENT)
  confirmBillingIp(@Query() { token }: BillingIpConfirmationQueryDto, @Req() request: Request): Promise<void> {
    return this.checkouts.confirmIp(token, requestIp(request));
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

  @Post('/payment-authorizations/:id/withdraw')
  @AuthRoute()
  @HttpCode(HttpStatus.NO_CONTENT)
  withdrawPaymentAuthorization(@Auth() auth: AuthDto, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.subscriptions.withdrawPaymentAuthorization(auth.id, id);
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
