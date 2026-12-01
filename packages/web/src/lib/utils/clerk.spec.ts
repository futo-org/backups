import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type FakeScript = {
  src?: string;
  dataset: Record<string, string>;
  listeners: Record<string, () => void>;
  addEventListener: (type: string, listener: () => void) => void;
};

type ScriptOutcome = 'load' | 'error' | 'hang';

const KEY = 'pk_live_Y2xlcmsuZnV0by5jbG91ZCQ';

const stubDocument = (outcome: ScriptOutcome) => {
  const scripts: FakeScript[] = [];
  vi.stubGlobal('document', {
    createElement: (): FakeScript => {
      const listeners: Record<string, () => void> = {};
      return {
        dataset: {},
        listeners,
        addEventListener: (type, listener) => {
          listeners[type] = listener;
        },
      };
    },
    head: {
      append: (script: FakeScript) => {
        scripts.push(script);
        if (outcome !== 'hang') {
          queueMicrotask(() => script.listeners[outcome]?.());
        }
      },
    },
  });
  return scripts;
};

const stubClerk = () => {
  const calls: string[] = [];
  const clerk = {
    load: vi.fn(() => {
      calls.push('load');
      return Promise.resolve();
    }),
    signOut: vi.fn((afterSignOut: () => Promise<void>) => {
      calls.push('signOut');
      return afterSignOut();
    }),
  };
  vi.stubGlobal('Clerk', clerk);
  return { clerk, calls };
};

const importClerk = async () => {
  vi.resetModules();
  return await import('./clerk');
};

describe('getFrontendApi', () => {
  it('decodes the frontend API host from a live key', async () => {
    const { getFrontendApi } = await importClerk();
    expect(getFrontendApi(KEY)).toBe('clerk.futo.cloud');
  });

  it('decodes the frontend API host from a test key', async () => {
    const { getFrontendApi } = await importClerk();
    expect(
      getFrontendApi(`pk_test_${btoa('happy-cat-1.clerk.accounts.dev$')}`),
    ).toBe('happy-cat-1.clerk.accounts.dev');
  });

  it('rejects keys without the trailing marker', async () => {
    const { getFrontendApi } = await importClerk();
    expect(getFrontendApi(`pk_live_${btoa('clerk.futo.cloud')}`)).toBeNull();
  });

  it('rejects malformed keys', async () => {
    const { getFrontendApi } = await importClerk();
    expect(getFrontendApi('not-a-key')).toBeNull();
    expect(getFrontendApi('pk_live_%%%')).toBeNull();
  });
});

describe('signOutOfClerk', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('loads clerk-js from the frontend API with the publishable key', async () => {
    const scripts = stubDocument('load');
    stubClerk();
    const { signOutOfClerk } = await importClerk();

    await signOutOfClerk(KEY);

    expect(scripts.map((script) => script.src)).toEqual([
      'https://clerk.futo.cloud/npm/@clerk/clerk-js@6/dist/clerk.browser.js',
    ]);
    expect(scripts[0].dataset.clerkPublishableKey).toBe(KEY);
  });

  it('loads Clerk before signing out and keeps Clerk from navigating', async () => {
    stubDocument('load');
    const { clerk, calls } = stubClerk();
    const { signOutOfClerk } = await importClerk();

    await signOutOfClerk(KEY);

    expect(calls).toEqual(['load', 'signOut']);
    expect(clerk.signOut).toHaveBeenCalledWith(expect.any(Function));
  });

  it('finishes when clerk-js fails to load', async () => {
    stubDocument('error');
    const { clerk } = stubClerk();
    const { signOutOfClerk } = await importClerk();

    await expect(signOutOfClerk(KEY)).resolves.toBeUndefined();
    expect(clerk.signOut).not.toHaveBeenCalled();
  });

  it('gives up after five seconds when clerk-js never loads', async () => {
    vi.useFakeTimers();
    stubDocument('hang');
    const { clerk } = stubClerk();
    const { signOutOfClerk } = await importClerk();

    const signingOut = signOutOfClerk(KEY);
    await vi.advanceTimersByTimeAsync(5000);

    await expect(signingOut).resolves.toBeUndefined();
    expect(clerk.signOut).not.toHaveBeenCalled();
  });

  it('skips Clerk for an invalid publishable key', async () => {
    const scripts = stubDocument('load');
    const { signOutOfClerk } = await importClerk();

    await signOutOfClerk('not-a-key');

    expect(scripts).toHaveLength(0);
  });
});
