<script lang="ts">
  import type { BackupStatus } from '$lib/api/fetch-client';
  import { Badge, type Color } from '@immich/ui';

  type Props = { status: BackupStatus | null };

  const { status }: Props = $props();

  const colors: Record<BackupStatus, Color> = {
    complete: 'success',
    warn: 'warning',
    failed: 'danger',
    incomplete: 'info',
    cancelled: 'secondary',
    skipped: 'secondary',
  };
</script>

{#if status}
  <Badge size="small" color={colors[status]}>{status}</Badge>
{:else}
  <span>—</span>
{/if}
