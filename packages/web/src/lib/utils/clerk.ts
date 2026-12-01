type ClerkGlobal = {
  load: (options: { ui: { ClerkUI: Promise<unknown> } }) => Promise<void>;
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

const injectClerkUi = async (frontendApi: string) => {
  await injectScript(
    `https://${frontendApi}/npm/@clerk/ui@1/dist/ui.browser.js`,
  );
  const ClerkUI = (globalThis as ClerkWindow).__internal_ClerkUICtor;
  if (!ClerkUI) {
    throw new Error('Clerk UI loaded without exposing its constructor');
  }
  return ClerkUI;
};

const injectClerk = async (publishableKey: string, frontendApi: string) => {
  const ClerkUI = injectClerkUi(frontendApi);
  const uiReady = ClerkUI.then(
    () => true,
    (error: unknown) => {
      console.warn(error);
      return false;
    },
  );

  await injectScript(
    `https://${frontendApi}/npm/@clerk/clerk-js@6/dist/clerk.browser.js`,
    { clerkPublishableKey: publishableKey },
  );
  const instance = (globalThis as ClerkWindow).Clerk;
  if (!instance) {
    throw new Error('clerk-js loaded without exposing window.Clerk');
  }

  await instance.load({ ui: { ClerkUI } });
  return { instance, uiReady };
};

let clerk: ReturnType<typeof injectClerk> | undefined;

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

const loadClerkWithUi = async (publishableKey: string) => {
  const { instance, uiReady } = await loadClerk(publishableKey);
  return (await uiReady) ? instance : undefined;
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
      .then(({ instance }) => instance.signOut(() => Promise.resolve()))
      .catch((error) => console.warn(error)),
  );
};

export const openClerkProfile = async (publishableKey: string) => {
  try {
    const instance = await withinTimeout(loadClerkWithUi(publishableKey));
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
