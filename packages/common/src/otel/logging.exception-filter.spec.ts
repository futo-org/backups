await import('@nestjs/common');
import { type ArgumentsHost, type ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { type MetricService } from 'nestjs-otel';
import { lastValueFrom, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LoggerRepository } from './logger.repository.js';
import { LoggingExceptionFilter } from './logging.exception-filter.js';
import { LoggingInterceptor } from './logging.interceptor.js';
import { WideContextRepository } from './wideContext.repository.js';

const makeRequest = () => ({
  method: 'GET',
  path: '/api/repositories/abc',
  route: { path: '/api/repositories/:id' },
  headers: {
    'x-request-id': 'request-id',
    'x-sdk-version': '1.37.0',
    'x-host-app': 'immich',
    'x-host-version': '2.4.0',
  },
});

const makeHost = (request: object) =>
  ({ switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({}) }) }) as unknown as ArgumentsHost;

describe(LoggingExceptionFilter.name, () => {
  let logger: LoggerRepository;
  let wideContext: WideContextRepository;
  let counter: { add: ReturnType<typeof vi.fn> };
  let metricService: MetricService;
  let baseCatch: ReturnType<typeof vi.spyOn>;
  let sut: LoggingExceptionFilter;

  beforeEach(() => {
    logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as LoggerRepository;
    wideContext = new WideContextRepository();
    counter = { add: vi.fn() };
    metricService = { getCounter: () => counter } as unknown as MetricService;
    baseCatch = vi.spyOn(BaseExceptionFilter.prototype, 'catch').mockImplementation(() => {});
    sut = new LoggingExceptionFilter(logger, wideContext, metricService);
  });

  it('should log and count a request rejected before the interceptor at warn', () => {
    const request = makeRequest();
    const host = makeHost(request);
    const error = new UnauthorizedException('Invalid access token');
    wideContext.addContext('customerId', 'customer-id');

    sut.catch(error, host);

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        request_id: 'request-id',
        method: 'GET',
        path: '/api/repositories/abc',
        sdk_version: '1.37.0',
        host_app: 'immich',
        host_version: '2.4.0',
        status_code: 401,
        outcome: 'error',
        error: expect.objectContaining({ type: 'UnauthorizedException', message: 'Invalid access token' }),
        duration_ms: expect.any(Number),
        customerId: 'customer-id',
        _msg: 'GET /api/repositories/:id (ERROR UnauthorizedException)',
      }),
    );
    expect(logger.error).not.toHaveBeenCalled();
    expect(counter.add).toHaveBeenCalledWith(1, {
      handler: '/api/repositories/:id',
      method: 'GET',
      status: 401,
      customerId: 'customer-id',
    });
    expect(baseCatch).toHaveBeenCalledWith(error, host);
  });

  it('should log server errors at error', () => {
    sut.catch(new Error('boom'), makeHost(makeRequest()));

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ status_code: 500, _msg: 'GET /api/repositories/:id (ERROR Error)' }),
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('should not log a request the interceptor already logged', async () => {
    const request = makeRequest();
    const host = makeHost(request);
    const error = new ForbiddenException();
    const interceptor = new LoggingInterceptor(logger, wideContext, metricService);
    const context = {
      ...makeHost(request),
      getClass: () => ({ name: 'RepositoryController' }),
      getHandler: () => ({ name: 'get' }),
    } as unknown as ExecutionContext;

    await expect(lastValueFrom(interceptor.intercept(context, { handle: () => throwError(() => error) }))).rejects.toBe(
      error,
    );
    sut.catch(error, host);

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(counter.add).toHaveBeenCalledTimes(1);
    expect(baseCatch).toHaveBeenCalledWith(error, host);
  });
});
