import { type ArgumentsHost, Catch, Injectable, Scope } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { type Counter } from '@opentelemetry/api';
import { type Request } from 'express';
import { MetricService } from 'nestjs-otel';
import { randomUUID } from 'node:crypto';
import { LoggerRepository } from './logger.repository.js';
import { clientIdentity, getRequestCounter, interceptedRequests, recordRequest } from './logging.interceptor.js';
import { WideContextRepository } from './wideContext.repository.js';

// Guards run before interceptors, so a request a guard rejects never reaches
// LoggingInterceptor. Nest only hands filters the raw request, not the
// Controller.method, so the handler is the matched route pattern (bounded).
@Catch()
@Injectable({ scope: Scope.REQUEST })
export class LoggingExceptionFilter extends BaseExceptionFilter {
  private readonly startTime = Date.now();
  private readonly requestCount: Counter;

  constructor(
    private readonly logger: LoggerRepository,
    private readonly wideContext: WideContextRepository,
    metricService: MetricService,
  ) {
    super();
    this.requestCount = getRequestCounter(metricService);
  }

  override catch(exception: any, host: ArgumentsHost) {
    const request = host.switchToHttp().getRequest<Request>();
    if (!interceptedRequests.has(request)) {
      this.logRejection(exception, request);
    }
    super.catch(exception, host);
  }

  private logRejection(error: any, request: Request) {
    const handler: string = request.route?.path ?? 'unknown';
    const status: number = error?.status ?? 500;
    const event: Record<string, unknown> = {
      request_id: request.headers['x-request-id'] ?? randomUUID(),
      timestamp: new Date(this.startTime).toISOString(),
      method: request.method,
      path: request.path,
      ...clientIdentity(request),
      status_code: status,
      outcome: 'error',
      error: {
        type: error?.name,
        message: error?.message,
        code: error?.code,
        cause: error?.cause,
        retriable: error?.retriable ?? false,
      },
      duration_ms: Date.now() - this.startTime,
      _msg: `${request.method} ${handler} (ERROR ${error?.name})`,
    };

    this.wideContext.applyContext(event);
    recordRequest(this.requestCount, handler, request.method, event);

    if (status < 500) {
      this.logger.warn(event);
    } else {
      this.logger.error(event);
    }
  }
}
