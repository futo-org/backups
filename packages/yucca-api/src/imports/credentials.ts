import { ServiceUnavailableException } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';

export const credentials = z.strictObject({
  access: z.string().trim().min(1).max(256),
  secret: z.string().min(1).max(1024),
  token: z.string().max(8192).optional(),
});
type Credentials = z.infer<typeof credentials>;
function master() {
  const encoded = process.env.IMPORT_MASTER_KEY;
  if (!encoded || !/^[0-9a-f]{64}$/i.test(encoded)) {
    throw new ServiceUnavailableException('Imports are not configured');
  }
  return Buffer.from(encoded, 'hex');
}
function encrypt(key: Buffer, data: Buffer, context: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(context));
  return Buffer.concat([nonce, cipher.update(data), cipher.final(), cipher.getAuthTag()]).toString('base64');
}
function decrypt(key: Buffer, encoded: string, context: string) {
  const data = Buffer.from(encoded, 'base64');
  const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
  cipher.setAAD(Buffer.from(context));
  cipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]);
}
export function seal(context: string, values: Credentials) {
  const key = randomBytes(32);
  return (
    encrypt(master(), key, context) +
    '.' +
    encrypt(key, Buffer.from(JSON.stringify(credentials.parse(values))), context)
  );
}
export function unseal(context: string, value: string) {
  const [wrapped, data] = z.tuple([z.base64(), z.base64()]).parse(value.split('.'));
  return credentials.parse(JSON.parse(decrypt(decrypt(master(), wrapped, context), data, context).toString()));
}
