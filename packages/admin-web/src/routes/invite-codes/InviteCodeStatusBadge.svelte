<script lang="ts">
  import type { InviteCodeDto } from '$lib/api/fetch-client';
  import { Badge, type Color } from '@immich/ui';

  type Props = { inviteCode: InviteCodeDto };

  const { inviteCode }: Props = $props();

  const status = $derived.by((): { label: string; color: Color } => {
    if (inviteCode.revokedAt) {
      return { label: 'Revoked', color: 'danger' };
    }
    if (inviteCode.expiresAt && new Date(inviteCode.expiresAt).getTime() <= Date.now()) {
      return { label: 'Expired', color: 'secondary' };
    }
    if (inviteCode.maxUses !== null && inviteCode.uses >= inviteCode.maxUses) {
      return { label: 'Used up', color: 'warning' };
    }
    return { label: 'Active', color: 'success' };
  });
</script>

<Badge size="small" color={status.color}>{status.label}</Badge>
