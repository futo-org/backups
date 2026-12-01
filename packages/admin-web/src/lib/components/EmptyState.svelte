<script lang="ts">
  import { Button, LoadingSpinner, Text } from '@immich/ui';
  import { mdiRefresh } from '@mdi/js';

  type Props = { loading?: boolean; failed?: boolean; onRetry?: () => unknown; message: string };

  const { loading = false, failed = false, onRetry, message }: Props = $props();
</script>

<div
  class="flex min-h-32 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-gray-300 p-8 dark:border-gray-700"
>
  {#if loading}
    <LoadingSpinner />
  {:else if failed}
    <Text color="danger">Couldn't load this.</Text>
    {#if onRetry}
      <Button size="small" variant="outline" leadingIcon={mdiRefresh} onclick={() => onRetry()}>Retry</Button>
    {/if}
  {:else}
    <Text color="muted">{message}</Text>
  {/if}
</div>
