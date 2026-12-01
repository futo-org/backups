import { getAuth } from '$lib/api/fetch-client';
import { redirectToLogin } from '$lib/utils/auth';
import type { LayoutLoad } from './$types';

export const ssr = false;
export const prerender = false;

export const load: LayoutLoad = async ({ fetch }) => {
  try {
    return { auth: await getAuth({ fetch }) };
  } catch {
    redirectToLogin();
    return { auth: null };
  }
};
