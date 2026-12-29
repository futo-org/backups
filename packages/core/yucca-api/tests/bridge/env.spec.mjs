import { jest } from '@jest/globals';
import { safeParse } from './rust.mjs';

jest.unstable_mockModule('src/env.js', () => ({
  envSchema: { safeParse: safeParse('env', 'parseEnv') },
  jwtKeys: { safeParse: safeParse('env', 'parseJwtKeys') },
}));

await import('@oracle/env.spec.ts');
