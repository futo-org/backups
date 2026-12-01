type ClerkGlobal = {
  load: (options: { ui: { ClerkUI: unknown } }) => Promise<void>;
  signOut: (afterSignOut: () => Promise<void>) => Promise<void>;
  openUserProfile: () => void;
  user?: unknown;
};

type ClerkWindow = {
  Clerk?: ClerkGlobal;
  __internal_ClerkUICtor?: unknown;
};

const CLERK_TIMEOUT_MS = 5000;

export const getFrontendApi = (publishableKey: string) => {
  const encoded = publishableKey.split('_')[2];
  if (!encoded) {
    return null;
  }

  try {
    const decoded = atob(encoded);
    return decoded.endsWith('$') ? decoded.slice(0, -1) : null;
  } catch {
    return null;
  }
};

const injectScript = (src: string, attributes: Record<string, string> = {}) =>
  new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.crossOrigin = 'anonymous';
    Object.assign(script.dataset, attributes);
    script.addEventListener('load', () => resolve());
    script.addEventListener('error', () =>
      reject(new Error(`Failed to load ${src}`)),
    );
    document.head.append(script);
  });

const injectClerk = async (publishableKey: string, frontendApi: string) => {
  await Promise.all([
    injectScript(`https://${frontendApi}/npm/@clerk/ui@1/dist/ui.browser.js`),
    injectScript(
      `https://${frontendApi}/npm/@clerk/clerk-js@6/dist/clerk.browser.js`,
      { clerkPublishableKey: publishableKey },
    ),
  ]);

  const { Clerk: instance, __internal_ClerkUICtor: ClerkUI } =
    globalThis as ClerkWindow;
  if (!instance || !ClerkUI) {
    throw new Error('Clerk scripts loaded without exposing their globals');
  }

  await instance.load({ ui: { ClerkUI } });
  return instance;
};

let clerk: Promise<ClerkGlobal> | undefined;

const loadClerk = (publishableKey: string) => {
  const frontendApi = getFrontendApi(publishableKey);
  if (!frontendApi) {
    return Promise.reject(new Error('Invalid Clerk publishable key'));
  }

  clerk ??= injectClerk(publishableKey, frontendApi).catch((error: unknown) => {
    clerk = undefined;
    throw error;
  });

  return clerk;
};

const withinTimeout = async <T>(promise: Promise<T>) => {
  let cancel: (() => void) | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    const timer = setTimeout(resolve, CLERK_TIMEOUT_MS);
    cancel = () => clearTimeout(timer);
  });

  try {
    return await Promise.race([promise, timeout]);
  } finally {
    cancel?.();
  }
};

export const signOutOfClerk = async (publishableKey: string) => {
  await withinTimeout(
    loadClerk(publishableKey)
      .then((instance) => instance.signOut(() => Promise.resolve()))
      .catch((error) => console.warn(error)),
  );
};

export const openClerkProfile = async (publishableKey: string) => {
  try {
    const instance = await withinTimeout(loadClerk(publishableKey));
    if (!instance?.user) {
      return false;
    }

    instance.openUserProfile();
    return true;
  } catch (error) {
    console.warn(error);
    return false;
  }
};
