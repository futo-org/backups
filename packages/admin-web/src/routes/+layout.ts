import { getAuth } from '$lib/api/fetch-client';
import { redirectToLogin } from '$lib/utils/auth';
import { errorMessage } from '$lib/utils/handle-error';
import { HttpError } from '@oazapfts/runtime';
import type { LayoutLoad } from './$types';

export const ssr = false;
export const prerender = false;

export const load: LayoutLoad = async ({ fetch }) => {
  try {
    return { auth: await getAuth({ fetch }), authError: null };
  } catch (error) {
    if (error instanceof HttpError && error.status === 401) {
      redirectToLogin();
      return { auth: null, authError: null };
    }
    return { auth: null, authError: errorMessage(error, 'The admin API is unreachable') };
  }
};
