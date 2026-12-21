import { revokeBillingEntitlement, revokeStorageCredits, type BillingEntitlementDto } from '$lib/api/fetch-client';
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

export async function withdrawStorageCredit(userId: string, creditId: string) {
  const confirmed = await modalManager.showDialog({
    title: 'Withdraw unused credits',
    prompt: 'Withdraw the remaining credits from this top-up? Storage already covered will stay covered.',
    confirmText: 'Withdraw credits',
    confirmColor: 'danger',
  });
  if (!confirmed) {
    return false;
  }
  try {
    await revokeStorageCredits(userId, creditId);
    toastManager.success('Unused credits withdrawn');
    return true;
  } catch (error) {
    handleError(error, 'Failed to withdraw credits');
    return false;
  }
}
