import { createHash, randomBytes } from 'node:crypto';

export class CryptoRepository {
  randomHex(bytes: number) {
    return randomBytes(bytes).toString('hex');
  }

  randomBase64(bytes: number) {
    return randomBytes(bytes).toString('base64');
  }

  sha256Hex(value: string) {
    return createHash('sha256').update(value).digest('hex');
  }
}
