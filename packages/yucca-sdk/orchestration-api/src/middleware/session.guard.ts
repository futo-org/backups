import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { MetadataKey } from '../enum.js';
import { ApiKeyService } from '../services/apiKey.service.js';
import { Session, SessionService } from '../services/session.service.js';

export const PublicRoute = (): MethodDecorator => SetMetadata(MetadataKey.PublicRoute, true);

// API keys must not manage API keys or the connected account; either would let a leaked key outlive its revocation.
export const SessionOnly = (): ClassDecorator & MethodDecorator => SetMetadata(MetadataKey.SessionOnly, true);

export interface SessionRequest extends Request {
  session?: Session;
}

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly session: SessionService,
    private readonly apiKeys: ApiKeyService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.session.isEnabled()) {
      return true;
    }

    const request = context.switchToHttp().getRequest<SessionRequest>();
    const configuration = await this.session.cloudConfiguration();
    request.session =
      (await this.session.fromCookieHeader(request.headers.cookie, configuration)) ??
      (await this.apiKeys.authenticate(request.headers.authorization, configuration));

    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(MetadataKey.PublicRoute, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic || !this.session.isRequired(configuration)) {
      return true;
    }

    if (!request.session) {
      throw new UnauthorizedException('Log in to FUTO Backups to manage this instance');
    }

    const sessionOnly = this.reflector.getAllAndOverride<boolean | undefined>(MetadataKey.SessionOnly, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (sessionOnly && request.session.apiKeyId) {
      throw new ForbiddenException('Sign in to FUTO Backups to do this; an API key cannot');
    }

    return true;
  }
}
