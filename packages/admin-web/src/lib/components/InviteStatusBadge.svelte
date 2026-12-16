<script lang="ts">
  import { Badge, type Color } from '@immich/ui';

  type Invite = { revokedAt: string | null; expiresAt: string | null; maxUses: number | null; uses: number };

  type Props = { invite: Invite };

  const { invite }: Props = $props();

  const MAX_TIMEOUT_MS = 2_147_483_647;

  let now = $state(Date.now());

  $effect(() => {
    const expiresAt = invite.expiresAt ? Date.parse(invite.expiresAt) : null;
    const current = now;
    if (expiresAt === null || expiresAt <= current) {
      return;
    }
    const timer = setTimeout(() => (now = Date.now()), Math.min(expiresAt - current + 50, MAX_TIMEOUT_MS));
    return () => clearTimeout(timer);
  });

  const status = $derived.by((): { label: string; color: Color } => {
    if (invite.revokedAt) {
      return { label: 'Revoked', color: 'danger' };
    }
    if (invite.expiresAt && Date.parse(invite.expiresAt) <= now) {
      return { label: 'Expired', color: 'secondary' };
    }
    if (invite.maxUses !== null && invite.uses >= invite.maxUses) {
      return { label: 'Used up', color: 'warning' };
    }
    return { label: 'Active', color: 'success' };
  });
</script>

<Badge size="small" color={status.color}>{status.label}</Badge>
