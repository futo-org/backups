import { ForbiddenException } from '@nestjs/common';
import { AuthDto } from 'src/dto/api/auth.dto.js';
import { ApiTokenScope } from 'src/enum.js';

const WRITE_IMPLIES_READ = new Map<string, ApiTokenScope>(
  Object.values(ApiTokenScope)
    .filter((scope) => scope.endsWith(':read'))
    .map((read) => [read.replace(/:read$/, ':write'), read]),
);

export const hasScope = (granted: readonly string[], required: ApiTokenScope) =>
  granted.some((scope) => scope === required || WRITE_IMPLIES_READ.get(scope) === required);

export const normalizeScopes = (scopes: readonly ApiTokenScope[]) =>
  Object.values(ApiTokenScope).filter((scope) => scopes.includes(scope));

export const requireSession = ({ sessionId }: AuthDto) => {
  if (!sessionId) {
    throw new ForbiddenException('Sign in to do this; an API token cannot');
  }
  return sessionId;
};
