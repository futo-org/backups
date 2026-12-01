import { describe, expect, it } from 'vitest';
import { getFrontendApi } from './clerk';

describe('getFrontendApi', () => {
  it('decodes the frontend API host from a live key', () => {
    expect(getFrontendApi('pk_live_Y2xlcmsuZnV0by5jbG91ZCQ')).toBe(
      'clerk.futo.cloud',
    );
  });

  it('decodes the frontend API host from a test key', () => {
    expect(
      getFrontendApi(`pk_test_${btoa('happy-cat-1.clerk.accounts.dev$')}`),
    ).toBe('happy-cat-1.clerk.accounts.dev');
  });

  it('rejects keys without the trailing marker', () => {
    expect(getFrontendApi(`pk_live_${btoa('clerk.futo.cloud')}`)).toBeNull();
  });

  it('rejects malformed keys', () => {
    expect(getFrontendApi('not-a-key')).toBeNull();
    expect(getFrontendApi('pk_live_%%%')).toBeNull();
  });
});
