import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Request } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { apiEnv } from 'src/env.api.js';

export const INTERNAL_SECRET_HEADER = 'x-internal-secret';

const digest = (value: string) => createHash('sha256').update(value).digest();

@Injectable()
export class InternalGuard implements CanActivate {
  protected get secret() {
    return apiEnv.INTERNAL_SECRET;
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const secret = request.headers[INTERNAL_SECRET_HEADER];

    if (!this.secret || typeof secret !== 'string' || !timingSafeEqual(digest(secret), digest(this.secret))) {
      throw new UnauthorizedException();
    }
    return true;
  }
}

@Injectable()
export class BillingAdminGuard extends InternalGuard {
  protected override get secret() {
    return apiEnv.BILLING_ADMIN_INTERNAL_SECRET === apiEnv.INTERNAL_SECRET ? '' : apiEnv.BILLING_ADMIN_INTERNAL_SECRET;
  }
}
