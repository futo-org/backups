import type { LayoutLoad } from './$types';

export const ssr = false;

export const load: LayoutLoad = async ({ fetch }) => {
  try {
    const response = await fetch('/api/standalone/features', { signal: AbortSignal.timeout(3000) });
    const features = response.ok ? await response.json() : undefined;
    return { devices: features?.devices === true };
  } catch {
    return { devices: false };
  }
};
