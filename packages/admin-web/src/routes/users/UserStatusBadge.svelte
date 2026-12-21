<script lang="ts">
  import { Badge } from '@immich/ui';

  type Props = { disabled: boolean; deletionRequestedAt: string | null };

  const { disabled, deletionRequestedAt }: Props = $props();
</script>

{#if deletionRequestedAt}
  <Badge size="small" color="danger">Deleting</Badge>
{:else}
  <Badge size="small" color={disabled ? 'danger' : 'success'}>{disabled ? 'Disabled' : 'Active'}</Badge>
{/if}
