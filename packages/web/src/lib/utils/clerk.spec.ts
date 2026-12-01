import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type FakeScript = {
  src?: string;
  dataset: Record<string, string>;
  listeners: Record<string, () => void>;
  addEventListener: (type: string, listener: () => void) => void;
};

type ScriptOutcome = 'load' | 'error' | 'hang';

const KEY = 'pk_live_Y2xlcmsuZnV0by5jbG91ZCQ';

const CLERK_JS =
  'https://clerk.futo.cloud/npm/@clerk/clerk-js@6/dist/clerk.browser.js';
const CLERK_UI = 'https://clerk.futo.cloud/npm/@clerk/ui@1/dist/ui.browser.js';

type ScriptOutcomes = ScriptOutcome | ((src: string) => ScriptOutcome);

const stubDocument = (initialOutcome: ScriptOutcomes) => {
  const scripts: FakeScript[] = [];
  let outcome = initialOutcome;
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
        const current =
          typeof outcome === 'function' ? outcome(script.src ?? '') : outcome;
        if (current !== 'hang') {
          queueMicrotask(() => script.listeners[current]?.());
        }
      },
    },
  });
  return {
    scripts,
    setOutcome: (next: ScriptOutcomes) => {
      outcome = next;
    },
  };
};

const ClerkUI = class {};

const SIGNED_IN_USER = { id: 'user_1' };

const stubClerk = (user: unknown = SIGNED_IN_USER) => {
  const calls: string[] = [];
  const clerk = {
    user,
    load: vi.fn((_options: { ui: { ClerkUI: Promise<unknown> } }) => {
      calls.push('load');
      return Promise.resolve();
    }),
    signOut: vi.fn((afterSignOut: () => Promise<void>) => {
      calls.push('signOut');
      return afterSignOut();
    }),
    openUserProfile: vi.fn(() => {
      calls.push('openUserProfile');
    }),
  };
  vi.stubGlobal('Clerk', clerk);
  vi.stubGlobal('__internal_ClerkUICtor', ClerkUI);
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

  it('loads clerk-js and its UI from the frontend API', async () => {
    const { scripts } = stubDocument('load');
    const { clerk } = stubClerk();
    const { signOutOfClerk } = await importClerk();

    await signOutOfClerk(KEY);

    expect(scripts.map((script) => script.src)).toEqual([CLERK_UI, CLERK_JS]);
    expect(scripts[1].dataset.clerkPublishableKey).toBe(KEY);
    await expect(clerk.load.mock.calls[0][0].ui.ClerkUI).resolves.toBe(ClerkUI);
  });

  it('signs out even when the Clerk UI script fails', async () => {
    stubDocument((src) => (src === CLERK_UI ? 'error' : 'load'));
    const { calls } = stubClerk();
    const { signOutOfClerk } = await importClerk();

    await signOutOfClerk(KEY);

    expect(calls).toEqual(['load', 'signOut']);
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
    const { scripts } = stubDocument('load');
    const { signOutOfClerk } = await importClerk();

    await signOutOfClerk('not-a-key');

    expect(scripts).toHaveLength(0);
  });
});

describe('openClerkProfile', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('opens the profile for a signed-in user', async () => {
    stubDocument('load');
    const { calls } = stubClerk();
    const { openClerkProfile } = await importClerk();

    await expect(openClerkProfile(KEY)).resolves.toBe(true);
    expect(calls).toEqual(['load', 'openUserProfile']);
  });

  it('falls back when Clerk has no signed-in user', async () => {
    stubDocument('load');
    const { clerk } = stubClerk(null);
    const { openClerkProfile } = await importClerk();

    await expect(openClerkProfile(KEY)).resolves.toBe(false);
    expect(clerk.openUserProfile).not.toHaveBeenCalled();
  });

  it('falls back when Clerk fails to load', async () => {
    stubDocument('error');
    const { clerk } = stubClerk();
    const { openClerkProfile } = await importClerk();

    await expect(openClerkProfile(KEY)).resolves.toBe(false);
    expect(clerk.openUserProfile).not.toHaveBeenCalled();
  });

  it('falls back when the Clerk UI script fails', async () => {
    stubDocument((src) => (src === CLERK_UI ? 'error' : 'load'));
    const { clerk } = stubClerk();
    const { openClerkProfile } = await importClerk();

    await expect(openClerkProfile(KEY)).resolves.toBe(false);
    expect(clerk.openUserProfile).not.toHaveBeenCalled();
  });

  it('falls back after five seconds and never opens the profile late', async () => {
    vi.useFakeTimers();
    const { scripts } = stubDocument('hang');
    const { clerk } = stubClerk();
    const { openClerkProfile } = await importClerk();

    const opening = openClerkProfile(KEY);
    await vi.advanceTimersByTimeAsync(5000);
    await expect(opening).resolves.toBe(false);

    for (const script of scripts) {
      script.listeners.load?.();
    }
    await vi.advanceTimersByTimeAsync(0);

    expect(clerk.openUserProfile).not.toHaveBeenCalled();
  });

  it('loads Clerk once for concurrent calls', async () => {
    const { scripts } = stubDocument('load');
    const { clerk } = stubClerk();
    const { openClerkProfile, signOutOfClerk } = await importClerk();

    await Promise.all([openClerkProfile(KEY), signOutOfClerk(KEY)]);

    expect(scripts).toHaveLength(2);
    expect(clerk.load).toHaveBeenCalledOnce();
  });

  it('retries loading after a failure', async () => {
    const { scripts, setOutcome } = stubDocument('error');
    stubClerk();
    const { openClerkProfile } = await importClerk();

    await expect(openClerkProfile(KEY)).resolves.toBe(false);
    setOutcome('load');

    await expect(openClerkProfile(KEY)).resolves.toBe(true);
    expect(scripts).toHaveLength(4);
  });
});
