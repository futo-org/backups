import { goto } from '$app/navigation';
import { page } from '$app/state';

export const setSearchParams = (updates: Record<string, string | undefined>) => {
  const url = new URL(page.url);
  for (const [key, value] of Object.entries(updates)) {
    if (value) {
      url.searchParams.set(key, value);
    } else {
      url.searchParams.delete(key);
    }
  }
  return goto(url, { replaceState: true, keepFocus: true, noScroll: true });
};

export const pickParam = <T extends string>(value: string | null, allowed: readonly T[]): T | undefined =>
  allowed.find((candidate) => candidate === value);
