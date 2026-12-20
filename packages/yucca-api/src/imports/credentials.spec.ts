import { randomBytes } from 'node:crypto';
import { seal, unseal } from './credentials.js';

describe('Import credentials', () => {
  const original = process.env.IMPORT_MASTER_KEY;
  const values = { access: 'temporary', secret: 'sensitive', token: 'session' };
  beforeEach(() => {
    process.env.IMPORT_MASTER_KEY = randomBytes(32).toString('hex');
  });
  afterEach(() => {
    if (original === undefined) {
      delete process.env.IMPORT_MASTER_KEY;
    } else {
      process.env.IMPORT_MASTER_KEY = original;
    }
  });
  it('binds credentials to the owner and scan, and randomizes each envelope', () => {
    const encrypted = seal('owner+scan', values);
    expect(encrypted).not.toContain(values.secret);
    expect(encrypted).not.toBe(seal('owner+scan', values));
    expect(unseal('owner+scan', encrypted)).toEqual(values);
    expect(() => unseal('another+scan', encrypted)).toThrow();
    expect(() => unseal('owner+scan', encrypted + '.extra')).toThrow();
    const [first, second] = encrypted.split('.');
    const changed = Buffer.from(second, 'base64');
    changed[15] ^= 1;
    expect(() => unseal('owner+scan', first + '.' + changed.toString('base64'))).toThrow();
  });
  it('fails closed with no wrapping key', () => {
    delete process.env.IMPORT_MASTER_KEY;
    expect(() => seal('owner+scan', values)).toThrow('Imports are not configured');
  });
});
