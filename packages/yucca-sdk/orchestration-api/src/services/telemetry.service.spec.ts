import { jest } from '@jest/globals';

const submitStructuredLog = jest.fn();
jest.unstable_mockModule('../backends/createBackend.js', () => ({
  createBackend: () => ({ submitStructuredLog }),
}));

const { TelemetryService } = await import('./telemetry.service.js');
const { default: packageJson } = await import('../../package.json', { with: { type: 'json' } });

const flushPromises = () => new Promise((resolve) => setImmediate(resolve));

const makeService = ({
  hasTelemetry,
  host,
}: {
  hasTelemetry: () => Promise<boolean>;
  host?: { app: string; version: string };
}) => {
  const config = { hasTelemetry: jest.fn(hasTelemetry) };
  const backend = { getBackend: jest.fn(() => Promise.resolve(undefined)) };
  const logger = { setContext: jest.fn(), debug: jest.fn(), warn: jest.fn() };
  const moduleConfig = { get: () => ({ host }) };

  const service = new TelemetryService(config as never, backend as never, logger as never, moduleConfig as never);

  return { service, backend, logger };
};

const makeSubmittingService = (host?: { app: string; version: string }) => {
  const made = makeService({ hasTelemetry: () => Promise.resolve(true), host });
  made.backend.getBackend.mockResolvedValue({ configuration: {} } as never);
  return made;
};

describe(TelemetryService.name, () => {
  beforeEach(() => {
    submitStructuredLog.mockClear();
  });

  it('logs a warning when reading the telemetry setting fails', async () => {
    const error = new Error('relation "futo_backups_config" does not exist');
    const { service, backend, logger } = makeService({ hasTelemetry: () => Promise.reject(error) });

    service.submitStructuredLog('Request failed', {});
    await flushPromises();

    expect(logger.warn).toHaveBeenCalledWith('Failed to submit structured log', 'Request failed', error);
    expect(backend.getBackend).not.toHaveBeenCalled();
  });

  it('sends the host app and version when the host is configured', async () => {
    const { service } = makeSubmittingService({ app: 'immich', version: '2.4.0' });

    service.submitStructuredLog('Backup failed', { reason: 'timeout' });
    await flushPromises();

    expect(submitStructuredLog).toHaveBeenCalledWith('Backup failed', {
      reason: 'timeout',
      version: packageJson.version,
      hostApp: 'immich',
      hostVersion: '2.4.0',
    });
  });

  it('omits the host fields when no host is configured', async () => {
    const { service } = makeSubmittingService();

    service.submitStructuredLog('Backup failed', { reason: 'timeout' });
    await flushPromises();

    expect(submitStructuredLog).toHaveBeenCalledWith('Backup failed', {
      reason: 'timeout',
      version: packageJson.version,
    });
  });
});
