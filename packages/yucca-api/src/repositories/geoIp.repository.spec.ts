import { fileURLToPath } from 'node:url';
import { workerEnv } from 'src/env.worker.js';
import { GeoIpRepository } from 'src/repositories/geoIp.repository.js';
import { newLoggerRepositoryMock } from '../../test/mocks.js';

const UNKNOWN = { country: 'unknown', asn: 'unknown', asOrg: 'unknown' };

describe(GeoIpRepository.name, () => {
  const { GEOIP_PATH } = workerEnv;
  let logger: ReturnType<typeof newLoggerRepositoryMock>;

  const open = (path: string) => {
    workerEnv.GEOIP_PATH = path;
    logger = newLoggerRepositoryMock();
    return new GeoIpRepository(logger as never);
  };

  afterAll(() => {
    workerEnv.GEOIP_PATH = GEOIP_PATH;
  });

  it.each([
    ['203.0.113.7', { country: 'DE', asn: 'AS64496', asOrg: 'Example Transit' }],
    ['2001:db8::5', { country: 'US', asn: 'AS64498', asOrg: 'Example Six' }],
    ['198.51.100.4', { country: 'unknown', asn: 'AS64497', asOrg: 'unknown' }],
    ['192.0.2.9', UNKNOWN],
    ['10.0.0.1', UNKNOWN],
    ['not an address', UNKNOWN],
    [null, UNKNOWN],
  ])('locates %s', (ipAddress, origin) => {
    const geoIp = open(fileURLToPath(new URL('../../test/fixtures/geoip', import.meta.url)));

    expect(geoIp.locate(ipAddress)).toEqual(origin);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('starts without the databases', () => {
    const geoIp = open('/nowhere');

    expect(geoIp.locate('203.0.113.7')).toEqual(UNKNOWN);
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });
});
