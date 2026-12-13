import type { LayoutLoad } from './$types';
import { redirect } from '@sveltejs/kit';

export const load: LayoutLoad = async ({ parent }) => {
  const { showBilling } = await parent();

  if (!showBilling) {
    redirect(302, '/dashboard');
  }
};
