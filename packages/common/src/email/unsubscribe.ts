import { createHmac, timingSafeEqual } from 'node:crypto';

const sign = (email: string, secret: string) =>
  createHmac('sha256', secret).update(`unsubscribe:v1:${email}`).digest('base64url');

export const signUnsubscribeToken = (email: string, secret: string): string => {
  const normalized = email.trim().toLowerCase();
  return `${Buffer.from(normalized).toString('base64url')}.${sign(normalized, secret)}`;
};

export const verifyUnsubscribeToken = (token: string, secret: string): string | null => {
  const [encodedEmail, signature, ...rest] = token.split('.');
  if (!encodedEmail || !signature || rest.length > 0 || !secret) {
    return null;
  }
  const email = Buffer.from(encodedEmail, 'base64url').toString('utf8');
  const expected = Buffer.from(sign(email, secret));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual) ? email : null;
};
