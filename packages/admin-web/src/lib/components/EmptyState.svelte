<script lang="ts">
  import { LoadingSpinner, Text } from '@immich/ui';

  type Props = { loading?: boolean; message: string };

  const { loading = false, message }: Props = $props();
</script>

<div
  class="flex min-h-32 items-center justify-center rounded-xl border border-dashed border-gray-300 p-8 dark:border-gray-700"
>
  {#if loading}
    <LoadingSpinner />
  {:else}
    <Text color="muted">{message}</Text>
  {/if}
</div>
