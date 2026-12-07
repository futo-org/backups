import { jest } from '@jest/globals';
import { TelemetryService } from './telemetry.service.js';

const flushPromises = () => new Promise((resolve) => setImmediate(resolve));

const makeService = ({ hasTelemetry }: { hasTelemetry: () => Promise<boolean> }) => {
  const config = { hasTelemetry: jest.fn(hasTelemetry) };
  const backend = { getBackend: jest.fn(() => Promise.resolve(undefined)) };
  const logger = { setContext: jest.fn(), debug: jest.fn(), warn: jest.fn() };

  const service = new TelemetryService(config as never, backend as never, logger as never);

  return { service, backend, logger };
};

describe(TelemetryService.name, () => {
  it('logs a warning when reading the telemetry setting fails', async () => {
    const error = new Error('relation "futo_backups_config" does not exist');
    const { service, backend, logger } = makeService({ hasTelemetry: () => Promise.reject(error) });

    service.submitStructuredLog('Request failed', {});
    await flushPromises();

    expect(logger.warn).toHaveBeenCalledWith('Failed to submit structured log', 'Request failed', error);
    expect(backend.getBackend).not.toHaveBeenCalled();
  });
});
