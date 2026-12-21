import { getBillingPricing } from '@futo-org/backups-api-client';
import { Injectable, NotFoundException } from '@nestjs/common';
import { YuccaBackend } from '../backends/yucca.backend.js';
import { REPOSITORY_DEFAULT_CLOUD_UUID } from '../const.js';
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
import { BackendRepository } from '../repositories/backend.repository.js';
import { explainUpstreamError } from '../utils/errors.js';
import { yuccaWellKnown } from '../wellKnown.js';

@Injectable()
export class BillingService {
  constructor(private readonly backends: BackendRepository) {}

  getBilling(): Promise<BillingDto> {
    return this.proxy((cloud) => cloud.getBilling() as Promise<BillingDto>);
  }

  async getPricing(): Promise<BillingPricingDto> {
    const cloud = await this.backends.getBackend(REPOSITORY_DEFAULT_CLOUD_UUID);
    const webUrl =
      cloud?.backend instanceof YuccaBackend ? await cloud.backend.getBaseUrl() : await yuccaWellKnown.getBaseUrl();
    return { ...(await getBillingPricing({ baseUrl: webUrl })), webUrl };
  }

  getBillingCountries(): Promise<BillingCountriesDto> {
    return this.proxy((cloud) => cloud.getBillingCountries() as Promise<BillingCountriesDto>);
  }

  startCheckout(dto: BillingCheckoutRequestDto): Promise<BillingCheckoutDto> {
    return this.proxy((cloud) => cloud.startCheckout(dto));
  }

  createSubscription(dto: BillingPaymentRequestDto): Promise<BillingPaymentDto> {
    return this.proxy((cloud) => cloud.createSubscription(dto) as Promise<BillingPaymentDto>);
  }

  confirmSubscription(dto: BillingPaymentFinishRequestDto): Promise<BillingPaymentDto> {
    return this.proxy((cloud) => cloud.confirmSubscription(dto) as Promise<BillingPaymentDto>);
  }

  startPaymentMethod(): Promise<BillingPaymentMethodDto> {
    return this.proxy((cloud) => cloud.startPaymentMethod());
  }

  replacePaymentMethod(dto: BillingPaymentMethodReplaceRequestDto): Promise<BillingPaymentMethodResultDto> {
    return this.proxy((cloud) => cloud.replacePaymentMethod(dto) as Promise<BillingPaymentMethodResultDto>);
  }

  finishPaymentMethod(dto: BillingPaymentMethodFinishRequestDto): Promise<BillingPaymentMethodResultDto> {
    return this.proxy((cloud) => cloud.finishPaymentMethod(dto) as Promise<BillingPaymentMethodResultDto>);
  }

  private async proxy<T>(call: (cloud: YuccaBackend) => Promise<T>): Promise<T> {
    const cloud = await this.backends.getBackend(REPOSITORY_DEFAULT_CLOUD_UUID);
    if (!(cloud?.backend instanceof YuccaBackend)) {
      throw new NotFoundException('No FUTO Backups account is connected');
    }

    try {
      return await call(cloud.backend);
    } catch (error) {
      explainUpstreamError(error);
    }
  }
}
