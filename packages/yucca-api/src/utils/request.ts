import { type Request } from 'express';

export const requestIp = (request: Request) => {
  const gatewayPeer = request.get('x-forwarded-for')?.split(',').at(-1)?.trim();

  return gatewayPeer || request.ip || null;
};

export type SpeedTestClient = {
  hostApp: string | null;
  hostVersion: string | null;
  sdkVersion: string | null;
  os: string | null;
  ipAddress: string | null;
};

export const speedTestClient = (request: Request): SpeedTestClient => {
  const read = (name: string) => request.get(name)?.trim().slice(0, 64) || null;

  return {
    hostApp: read('x-host-app'),
    hostVersion: read('x-host-version'),
    sdkVersion: read('x-sdk-version'),
    os: read('x-host-os'),
    ipAddress: requestIp(request),
  };
};
