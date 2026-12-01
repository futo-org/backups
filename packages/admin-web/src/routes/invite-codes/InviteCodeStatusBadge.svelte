<script lang="ts">
  import type { InviteCodeDto } from '$lib/api/fetch-client';
  import { Badge, type Color } from '@immich/ui';

  type Props = { inviteCode: InviteCodeDto };

  const { inviteCode }: Props = $props();

  const MAX_TIMEOUT_MS = 2_147_483_647;

  let now = $state(Date.now());

  $effect(() => {
    const expiresAt = inviteCode.expiresAt ? Date.parse(inviteCode.expiresAt) : null;
    const current = now;
    if (expiresAt === null || expiresAt <= current) {
      return;
    }
    const timer = setTimeout(() => (now = Date.now()), Math.min(expiresAt - current + 50, MAX_TIMEOUT_MS));
    return () => clearTimeout(timer);
  });

  const status = $derived.by((): { label: string; color: Color } => {
    if (inviteCode.revokedAt) {
      return { label: 'Revoked', color: 'danger' };
    }
    if (inviteCode.expiresAt && Date.parse(inviteCode.expiresAt) <= now) {
      return { label: 'Expired', color: 'secondary' };
    }
    if (inviteCode.maxUses !== null && inviteCode.uses >= inviteCode.maxUses) {
      return { label: 'Used up', color: 'warning' };
    }
    return { label: 'Active', color: 'success' };
  });
</script>

<Badge size="small" color={status.color}>{status.label}</Badge>
