type ClerkGlobal = {
  load: () => Promise<void>;
  signOut: (afterSignOut: () => Promise<void>) => Promise<void>;
};

const SIGN_OUT_TIMEOUT_MS = 5000;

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

const loadClerk = (publishableKey: string, frontendApi: string) =>
  new Promise<ClerkGlobal>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `https://${frontendApi}/npm/@clerk/clerk-js@6/dist/clerk.browser.js`;
    script.async = true;
    script.crossOrigin = 'anonymous';
    script.dataset.clerkPublishableKey = publishableKey;
    script.addEventListener('load', () => {
      const clerk = (globalThis as { Clerk?: ClerkGlobal }).Clerk;
      if (clerk) {
        resolve(clerk);
      } else {
        reject(new Error('clerk-js loaded without exposing window.Clerk'));
      }
    });
    script.addEventListener('error', () =>
      reject(new Error('Failed to load clerk-js')),
    );
    document.head.append(script);
  });

const signOut = async (publishableKey: string, frontendApi: string) => {
  const clerk = await loadClerk(publishableKey, frontendApi);
  await clerk.load();
  await clerk.signOut(() => Promise.resolve());
};

export const signOutOfClerk = async (publishableKey: string) => {
  const frontendApi = getFrontendApi(publishableKey);
  if (!frontendApi) {
    return;
  }

  const timeout = new Promise<void>((resolve) =>
    setTimeout(resolve, SIGN_OUT_TIMEOUT_MS),
  );
  await Promise.race([
    signOut(publishableKey, frontendApi).catch((error) => console.warn(error)),
    timeout,
  ]);
};
