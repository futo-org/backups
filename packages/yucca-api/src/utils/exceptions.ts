import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ForeignCheckoutError, PaymentDeclinedError } from 'src/repositories/billingProvider.repository.js';
import { TicketAction } from 'src/schema/enum.js';

export class FeatureNotEnabledException extends ForbiddenException {
  constructor(feature: string) {
    super(`Feature '${feature}' is not enabled for this account`);
  }
}

export class UnsupportedConnectionTypeException extends BadRequestException {
  constructor(connectionType: string) {
    super(`Unknown connection type '${connectionType}'`);
  }
}

export class ConnectionOwnsRepositoriesException extends BadRequestException {
  constructor() {
    super('Connection still owns repositories; adopt or delete them first');
  }
}

export class ConnectionHasWriteOnceRepositoriesException extends BadRequestException {
  constructor() {
    super('Connection holds write-only repositories; disable write-only on them first');
  }
}

export class TicketRequiredException extends ForbiddenException {
  constructor(action: TicketAction) {
    super(`Action '${action}' has not been confirmed`);
  }
}

export class RepositoryNotFoundException extends NotFoundException {
  constructor(id: string) {
    super(`No repository with id ${id}`);
  }
}

export const toHttpError = (error: unknown) => {
  if (error instanceof PaymentDeclinedError) {
    return new UnprocessableEntityException(error.message);
  }

  if (error instanceof ForeignCheckoutError) {
    return new NotFoundException('This checkout does not belong to your account');
  }

  return error;
};
