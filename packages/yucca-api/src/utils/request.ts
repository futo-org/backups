import { type Request } from 'express';

export const requestIp = (request: Request) => {
  const gatewayPeer = request.get('x-forwarded-for')?.split(',').at(-1)?.trim();

  return gatewayPeer || request.ip || null;
};
