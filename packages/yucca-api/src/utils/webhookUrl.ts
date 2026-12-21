import { BlockList, isIP } from 'node:net';

const reserved = new BlockList();

for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  reserved.addSubnet(network, prefix, 'ipv4');
}

for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  reserved.addSubnet(network, prefix, 'ipv6');
}

export const MAX_WEBHOOK_URL_LENGTH = 2048;

export const isReservedAddress = (address: string) => {
  const family = isIP(address);
  if (family === 0) {
    return true;
  }
  return reserved.check(address, family === 4 ? 'ipv4' : 'ipv6');
};

export const hostAddress = (url: URL) => {
  const host = url.hostname.replace(/^\[(.*)]$/, '$1');
  return isIP(host) === 0 ? null : host;
};

export const webhookUrlProblem = (value: string, allowPrivateNetworks: boolean): string | null => {
  if (value.length > MAX_WEBHOOK_URL_LENGTH) {
    return `The URL must be at most ${MAX_WEBHOOK_URL_LENGTH} characters`;
  }
  if (!URL.canParse(value)) {
    return 'The URL is not valid';
  }

  const url = new URL(value);
  const protocols = allowPrivateNetworks ? ['https:', 'http:'] : ['https:'];
  if (!protocols.includes(url.protocol)) {
    return allowPrivateNetworks ? 'The URL must use http or https' : 'The URL must use https';
  }
  if (url.username || url.password) {
    return 'The URL must not contain credentials';
  }

  const address = hostAddress(url);
  if (!allowPrivateNetworks && address !== null && isReservedAddress(address)) {
    return 'The URL must not point to a private or reserved address';
  }
  return null;
};
