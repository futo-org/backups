import { Injectable } from '@nestjs/common';
import { lookup as dnsLookup, LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { LookupFunction } from 'node:net';
import { env } from 'src/env.js';
import { hostAddress, isReservedAddress } from 'src/utils/webhookUrl.js';

export const WEBHOOK_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 2048;
const USER_AGENT = 'FUTO-Backups-Webhooks/1';

const storableText = (bytes: Buffer) => bytes.toString('utf8').slice(0, MAX_RESPONSE_BYTES).replaceAll('\0', '');

export interface WebhookResponse {
  status: number;
  body: string;
}

export class ReservedAddressError extends Error {
  constructor(host: string) {
    super(`${host} resolves only to private or reserved addresses`);
  }
}

const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses: LookupAddress[]) => {
    if (error) {
      callback(error, '', 0);
      return;
    }
    const allowed = addresses.filter(({ address }) => !isReservedAddress(address));
    if (allowed.length === 0) {
      callback(new ReservedAddressError(hostname), '', 0);
      return;
    }
    if (options.all) {
      (callback as unknown as (error: null, addresses: LookupAddress[]) => void)(null, allowed);
      return;
    }
    callback(null, allowed[0]!.address, allowed[0]!.family);
  });
};

@Injectable()
export class WebhookSenderRepository {
  post(url: URL, headers: Record<string, string>, body: string): Promise<WebhookResponse> {
    const guarded = !env.WEBHOOK_ALLOW_PRIVATE_NETWORKS;
    const address = hostAddress(url);
    if (guarded && address !== null && isReservedAddress(address)) {
      return Promise.reject(new ReservedAddressError(address));
    }

    const client = url.protocol === 'https:' ? https : http;
    return new Promise((resolve, reject) => {
      const request = client.request(
        url,
        {
          method: 'POST',
          headers: {
            ...headers,
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
            'user-agent': USER_AGENT,
          },
          agent: false,
          lookup: guarded ? publicOnlyLookup : undefined,
          signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
        },
        (response) => {
          const chunks: Buffer[] = [];
          let received = 0;
          const finish = () =>
            resolve({
              status: response.statusCode ?? 0,
              body: storableText(Buffer.concat(chunks)),
            });
          response.on('data', (chunk: Buffer) => {
            if (received < MAX_RESPONSE_BYTES) {
              chunks.push(chunk);
            }
            received += chunk.length;
            if (received >= MAX_RESPONSE_BYTES) {
              finish();
              response.destroy();
            }
          });
          response.on('end', finish);
          response.on('error', finish);
        },
      );
      request.on('error', reject);
      request.end(body);
    });
  }
}
