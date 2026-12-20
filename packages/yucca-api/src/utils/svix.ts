import { createHmac, timingSafeEqual } from 'node:crypto';

export interface SvixHeaders {
  id?: string;
  timestamp?: string;
  signature?: string;
}

const TOLERANCE_SECONDS = 5 * 60;

const signatureOf = (secret: string, id: string, timestamp: string, body: Buffer | string) =>
  createHmac('sha256', Buffer.from(secret.replace(/^whsec_/, ''), 'base64'))
    .update(`${id}.${timestamp}.`)
    .update(body)
    .digest();

export const signSvixPayload = (secrets: string[], id: string, timestamp: string, body: string) =>
  secrets.map((secret) => `v1,${signatureOf(secret, id, timestamp, body).toString('base64')}`).join(' ');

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
  const expected = signatureOf(secret, id, timestamp, rawBody);
  return signature.split(' ').some((entry) => {
    const [version, value] = entry.split(',');
    if (version !== 'v1' || !value) {
      return false;
    }
    const actual = Buffer.from(value, 'base64');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
};
