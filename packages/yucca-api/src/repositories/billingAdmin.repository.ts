import { billingAdminResultSchema, type BillingAdminAction } from '@common/server';
import {
  BadGatewayException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { adminEnv } from 'src/env.admin.js';

@Injectable()
export class BillingAdminRepository {
  async act(userId: string, staffSub: string, request: BillingAdminAction): Promise<{ url?: string }> {
    if (!adminEnv.YUCCA_API_INTERNAL_URL || !adminEnv.BILLING_ADMIN_INTERNAL_SECRET) {
      throw new ServiceUnavailableException('Staff billing operations are not configured');
    }

    const response = await fetch(new URL(`/api/internal/billing/${userId}/actions`, adminEnv.YUCCA_API_INTERNAL_URL), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Secret': adminEnv.BILLING_ADMIN_INTERNAL_SECRET },
      body: JSON.stringify({ staffSub, request }),
      signal: AbortSignal.timeout(30_000),
    }).catch(() => {
      throw new BadGatewayException('Could not reach the billing API');
    });

    if (response.status === 404) {
      throw new NotFoundException('This user has no billing customer');
    }

    if (response.status === 409) {
      throw new ConflictException('This billing operation is unavailable for the customer’s current status');
    }

    if (!response.ok) {
      throw new BadGatewayException('The billing API could not apply this operation');
    }

    const result = await response.json();

    return billingAdminResultSchema.parse(result);
  }
}
