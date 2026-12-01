import type { PageLoad } from './$types';
import {
  getEmailSubscription,
  type EmailSubscriptionDto,
} from '@futo-org/backups-api-client';

export const load: PageLoad = async ({ url, fetch }) => {
  const token = url.searchParams.get('token') ?? '';

  let subscription: EmailSubscriptionDto | null = null;
  if (token) {
    try {
      subscription = await getEmailSubscription(token, { fetch });
    } catch (error) {
      if ((error as { status?: number }).status !== 400) {
        throw error;
      }
    }
  }

  return { token, subscription };
};
