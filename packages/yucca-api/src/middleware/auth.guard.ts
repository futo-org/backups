import { FeatureFlagKey } from '@common/server';
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Scope,
  SetMetadata,
  UnauthorizedException,
  applyDecorators,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import { MetadataKey } from 'src/enum.js';
import { AuthService } from 'src/services/api/auth.service.js';
import { requestIp } from 'src/utils/request.js';

interface AuthRouteOptions {
  optional?: boolean;
}

export const AuthRoute = (options: AuthRouteOptions = {}): MethodDecorator => {
  return applyDecorators(SetMetadata(MetadataKey.Auth, options));
};

export const RequireFeature = (flag: FeatureFlagKey): MethodDecorator => {
  return applyDecorators(SetMetadata(MetadataKey.Feature, flag));
};

export interface AuthRequest extends Request {
  auth: AuthDto;
}

export const Auth = createParamDecorator((_, context: ExecutionContext): AuthDto => {
  return context.switchToHttp().getRequest<AuthRequest>().auth;
});

@Injectable({ scope: Scope.REQUEST })
export class AuthGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    private service: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler()];
    const options = this.reflector.getAllAndOverride<AuthRouteOptions | undefined>(MetadataKey.Auth, targets);
    if (!options) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthRequest>();
    try {
      request.auth = await this.service.authenticate(request.headers, requestIp(request));
    } catch (error) {
      if (options.optional && error instanceof UnauthorizedException) {
        return true;
      }
      throw error;
    }

    const feature = this.reflector.getAllAndOverride<FeatureFlagKey | undefined>(MetadataKey.Feature, targets);
    if (feature && !request.auth.features[feature]) {
      throw new ForbiddenException(`Feature '${feature}' is not enabled for this account`);
    }

    return true;
  }
}
