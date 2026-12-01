import { createHash, randomBytes } from 'node:crypto';

export class CryptoRepository {
  randomHex(bytes: number) {
    return randomBytes(bytes).toString('hex');
  }

  sha256Hex(value: string) {
    return createHash('sha256').update(value).digest('hex');
  }
}
