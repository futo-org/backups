import { revokeBillingEntitlement, type BillingEntitlementDto } from '$lib/api/fetch-client';
import { handleError } from '$lib/utils/handle-error';
import { modalManager, toastManager } from '@immich/ui';

export const confirmRevokeEntitlement = async (entitlement: Pick<BillingEntitlementDto, 'id' | 'email' | 'domain'>) => {
  const target = entitlement.domain ? `everyone on @${entitlement.domain}` : (entitlement.email ?? 'this user');
  const confirmed = await modalManager.showDialog({
    title: 'Revoke free storage',
    prompt: `Revoke this grant for ${target}? Any other active grants will still apply.`,
    confirmText: 'Revoke',
    confirmColor: 'danger',
  });
  if (!confirmed) {
    return;
  }
  try {
    const revoked = await revokeBillingEntitlement(entitlement.id);
    toastManager.success('Free storage revoked');
    return revoked;
  } catch (error) {
    handleError(error, 'Failed to revoke free storage');
  }
};
