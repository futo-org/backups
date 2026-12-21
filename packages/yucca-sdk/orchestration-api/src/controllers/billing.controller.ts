import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation } from '@nestjs/swagger';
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
  BillingPricingDto,
} from '../dto/billing.dto.js';
import { PublicRoute } from '../middleware/session.guard.js';
import { BillingService } from '../services/billing.service.js';

@Controller('/futo-backups/backend/billing')
export class BillingController {
  constructor(private readonly service: BillingService) {}

  @Get()
  @ApiOkResponse({ type: BillingDto })
  @ApiOperation({
    operationId: 'futoBackupsGetBilling',
    summary: 'Get billing',
    description:
      'Get the subscription, current estimate and statements of the connected FUTO Backups account. Fails with 404 when no account is connected.',
  })
  getBilling(): Promise<BillingDto> {
    return this.service.getBilling();
  }

  @Get('pricing')
  @PublicRoute()
  @ApiOkResponse({ type: BillingPricingDto })
  @ApiOperation({
    operationId: 'futoBackupsGetBillingPricing',
    summary: 'Get pricing',
    description: 'Get the public FUTO Backups price, whether or not an account is connected.',
  })
  getBillingPricing(): Promise<BillingPricingDto> {
    return this.service.getPricing();
  }

  @Get('countries')
  @ApiOkResponse({ type: BillingCountriesDto })
  @ApiOperation({
    operationId: 'futoBackupsGetBillingCountries',
    summary: 'List billing countries',
    description: 'List the countries the connected FUTO Backups account can pay from, and how each pays.',
  })
  getBillingCountries(): Promise<BillingCountriesDto> {
    return this.service.getBillingCountries();
  }

  @Post('checkout')
  @ApiCreatedResponse({ type: BillingCheckoutDto })
  @ApiOperation({
    operationId: 'futoBackupsStartCheckout',
    summary: 'Start a checkout',
    description: "Start paying from a country: either a card form for this page or a link to Stripe's page.",
  })
  startCheckout(@Body() dto: BillingCheckoutRequestDto): Promise<BillingCheckoutDto> {
    return this.service.startCheckout(dto);
  }

  @Post('subscription')
  @HttpCode(200)
  @ApiOkResponse({ type: BillingPaymentDto })
  @ApiOperation({
    operationId: 'futoBackupsCreateSubscription',
    summary: 'Subscribe',
    description: 'Subscribe with the card the card form confirmed.',
  })
  createSubscription(@Body() dto: BillingPaymentRequestDto): Promise<BillingPaymentDto> {
    return this.service.createSubscription(dto);
  }

  @Post('subscription/confirm')
  @HttpCode(200)
  @ApiOkResponse({ type: BillingPaymentDto })
  @ApiOperation({
    operationId: 'futoBackupsConfirmSubscription',
    summary: 'Confirm a subscription',
    description: 'Finish subscribing once the bank check has passed.',
  })
  confirmSubscription(@Body() dto: BillingPaymentFinishRequestDto): Promise<BillingPaymentDto> {
    return this.service.confirmSubscription(dto);
  }

  @Post('payment-method/start')
  @ApiCreatedResponse({ type: BillingPaymentMethodDto })
  @ApiOperation({
    operationId: 'futoBackupsStartPaymentMethod',
    summary: 'Start changing the card',
    description: "Start replacing the card: either a card form for this page or a link to Stripe's page.",
  })
  startPaymentMethod(): Promise<BillingPaymentMethodDto> {
    return this.service.startPaymentMethod();
  }

  @Post('payment-method/replace')
  @HttpCode(200)
  @ApiOkResponse({ type: BillingPaymentMethodResultDto })
  @ApiOperation({
    operationId: 'futoBackupsReplacePaymentMethod',
    summary: 'Replace the card',
    description: 'Replace the card with the one the card form confirmed, and charge any overdue payment to it.',
  })
  replacePaymentMethod(@Body() dto: BillingPaymentMethodReplaceRequestDto): Promise<BillingPaymentMethodResultDto> {
    return this.service.replacePaymentMethod(dto);
  }

  @Post('payment-method/finish')
  @HttpCode(200)
  @ApiOkResponse({ type: BillingPaymentMethodResultDto })
  @ApiOperation({
    operationId: 'futoBackupsFinishPaymentMethod',
    summary: 'Finish changing the card',
    description: 'Finish replacing the card once the bank check has passed.',
  })
  finishPaymentMethod(@Body() dto: BillingPaymentMethodFinishRequestDto): Promise<BillingPaymentMethodResultDto> {
    return this.service.finishPaymentMethod(dto);
  }
}
