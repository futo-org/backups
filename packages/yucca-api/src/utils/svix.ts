import { createHmac, timingSafeEqual } from 'node:crypto';

export interface SvixHeaders {
  id?: string;
  timestamp?: string;
  signature?: string;
}

const TOLERANCE_SECONDS = 5 * 60;

export const verifySvixSignature = (
  { id, timestamp, signature }: SvixHeaders,
  rawBody: Buffer,
  secret: string,
  now = Date.now(),
): boolean => {
  if (!id || !timestamp || !signature || !secret) {
    return false;
  }
  const sentAt = Number(timestamp);
  if (!Number.isFinite(sentAt) || Math.abs(now / 1000 - sentAt) > TOLERANCE_SECONDS) {
    return false;
  }
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = createHmac('sha256', key).update(`${id}.${timestamp}.`).update(rawBody).digest();
  return signature.split(' ').some((entry) => {
    const [version, value] = entry.split(',');
    if (version !== 'v1' || !value) {
      return false;
    }
    const actual = Buffer.from(value, 'base64');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
};
