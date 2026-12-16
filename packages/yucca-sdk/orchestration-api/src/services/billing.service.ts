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
} from '../dto/billing.dto.js';
import { BackendRepository } from '../repositories/backend.repository.js';

@Injectable()
export class BillingService {
  constructor(private readonly backends: BackendRepository) {}

  async getBilling(): Promise<BillingDto> {
    const cloud = await this.getCloudBackend();
    return cloud.getBilling() as Promise<BillingDto>;
  }

  async getBillingCountries(): Promise<BillingCountriesDto> {
    const cloud = await this.getCloudBackend();
    return cloud.getBillingCountries() as Promise<BillingCountriesDto>;
  }

  async startCheckout(dto: BillingCheckoutRequestDto): Promise<BillingCheckoutDto> {
    const cloud = await this.getCloudBackend();
    return cloud.startCheckout(dto);
  }

  async createSubscription(dto: BillingPaymentRequestDto): Promise<BillingPaymentDto> {
    const cloud = await this.getCloudBackend();
    return cloud.createSubscription(dto) as Promise<BillingPaymentDto>;
  }

  async confirmSubscription(dto: BillingPaymentFinishRequestDto): Promise<BillingPaymentDto> {
    const cloud = await this.getCloudBackend();
    return cloud.confirmSubscription(dto) as Promise<BillingPaymentDto>;
  }

  async startPaymentMethod(): Promise<BillingPaymentMethodDto> {
    const cloud = await this.getCloudBackend();
    return cloud.startPaymentMethod();
  }

  async replacePaymentMethod(dto: BillingPaymentMethodReplaceRequestDto): Promise<BillingPaymentMethodResultDto> {
    const cloud = await this.getCloudBackend();
    return cloud.replacePaymentMethod(dto) as Promise<BillingPaymentMethodResultDto>;
  }

  async finishPaymentMethod(dto: BillingPaymentMethodFinishRequestDto): Promise<BillingPaymentMethodResultDto> {
    const cloud = await this.getCloudBackend();
    return cloud.finishPaymentMethod(dto) as Promise<BillingPaymentMethodResultDto>;
  }

  private async getCloudBackend() {
    const cloud = await this.backends.getBackend(REPOSITORY_DEFAULT_CLOUD_UUID);
    if (!(cloud?.backend instanceof YuccaBackend)) {
      throw new NotFoundException('No FUTO Backups account is connected');
    }

    return cloud.backend;
  }
}
