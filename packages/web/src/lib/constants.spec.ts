import { afterEach, describe, expect, it, vi } from 'vitest';

const env: Record<string, string | undefined> = {};
vi.mock('$env/dynamic/public', () => ({ env }));

const { getAccountUrl, getClerkPublishableKey } = await import('./constants');

describe('getAccountUrl', () => {
  afterEach(() => {
    delete env.PUBLIC_ACCOUNT_URL;
  });

  it('defaults to the current account page', () => {
    expect(getAccountUrl()).toBe('https://auth.futo.cloud');
  });

  it('uses PUBLIC_ACCOUNT_URL when it is set', () => {
    env.PUBLIC_ACCOUNT_URL = 'https://accounts.futo.cloud/user';
    expect(getAccountUrl()).toBe('https://accounts.futo.cloud/user');
  });
});

describe('getClerkPublishableKey', () => {
  afterEach(() => {
    delete env.PUBLIC_CLERK_PUBLISHABLE_KEY;
  });

  it('is unset by default', () => {
    expect(getClerkPublishableKey()).toBeUndefined();
  });

  it('uses PUBLIC_CLERK_PUBLISHABLE_KEY when it is set', () => {
    env.PUBLIC_CLERK_PUBLISHABLE_KEY = 'pk_live_Y2xlcmsuZnV0by5jbG91ZCQ';
    expect(getClerkPublishableKey()).toBe('pk_live_Y2xlcmsuZnV0by5jbG91ZCQ');
  });
});
