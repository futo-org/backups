import { revokeInviteCode, type InviteCodeDto } from '$lib/api/fetch-client';
import { handleError } from '$lib/utils/handle-error';
import { modalManager, toastManager } from '@immich/ui';

export const confirmRevokeInviteCode = async (inviteCode: InviteCodeDto) => {
  const confirmed = await modalManager.showDialog({
    title: 'Revoke invite code',
    prompt: `Revoke ${inviteCode.name} (${inviteCode.code})? Nobody can sign up with it anymore. Accounts already created with it are not affected.`,
    confirmText: 'Revoke',
    confirmColor: 'danger',
  });
  if (!confirmed) {
    return;
  }
  try {
    const response = await revokeInviteCode(inviteCode.id);
    toastManager.success('Invite code revoked');
    return response.inviteCode;
  } catch (error) {
    handleError(error, 'Failed to revoke the invite code');
  }
};
