import { LoggerRepository } from '@common/server/otel';
import { Injectable } from '@nestjs/common';
import { type AsnResponse, type CountryResponse, Reader, type Response } from 'mmdb-lib';
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import path from 'node:path';
import { workerEnv } from 'src/env.worker.js';

const UNKNOWN = 'unknown';

export type Origin = { country: string; asn: string; asOrg: string };

@Injectable()
export class GeoIpRepository {
  private readonly countries: Reader<CountryResponse> | null;
  private readonly networks: Reader<AsnResponse> | null;

  constructor(private readonly logger: LoggerRepository) {
    this.countries = this.open('country.mmdb');
    this.networks = this.open('asn.mmdb');
  }

  locate(ipAddress: string | null): Origin {
    const address = ipAddress && isIP(ipAddress) ? ipAddress : null;
    const network = address ? this.networks?.get(address) : null;

    return {
      country: (address && this.countries?.get(address)?.country?.iso_code) || UNKNOWN,
      asn: network?.autonomous_system_number ? `AS${network.autonomous_system_number}` : UNKNOWN,
      asOrg: network?.autonomous_system_organization || UNKNOWN,
    };
  }

  private open<T extends Response>(name: string): Reader<T> | null {
    const file = path.join(workerEnv.GEOIP_PATH, name);
    try {
      return new Reader<T>(readFileSync(file));
    } catch (error) {
      this.logger.warn(`Cannot read ${file}, so the origin of speed tests stays unknown: ${error}`);
      return null;
    }
  }
}
