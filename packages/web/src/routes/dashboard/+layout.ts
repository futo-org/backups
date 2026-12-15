import type { LayoutLoad } from './$types';
import { getFamily } from '@futo-org/backups-api-client';
import { redirect } from '@sveltejs/kit';

export const ssr = false;

export const load: LayoutLoad = async ({ parent, fetch }) => {
  const { user } = await parent();

  if (!user) {
    redirect(302, '/');
  }

  const family = await getFamily({ fetch }).catch(() => null);

  return {
    showFamily:
      user.features['families'] === true || (family?.members.length ?? 0) > 1,
    showBilling: user.features['billing'] === true,
  };
};
