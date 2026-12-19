<script lang="ts">
  import { Card, CardBody, CardHeader, CardTitle, Text } from '@immich/ui';
  import type { Snippet } from 'svelte';

  type Props = {
    title: string;
    description?: string;
    total: number;
    shown: number;
    empty: string;
    summary?: Snippet;
    children: Snippet;
  };

  const { title, description, total, shown, empty, summary, children }: Props = $props();
</script>

<Card>
  <CardHeader>
    <div class="flex flex-wrap items-baseline justify-between gap-2">
      <CardTitle tag="h2" size="small">{title}</CardTitle>
      {#if total > shown}
        <Text size="small" color="muted">Showing {shown} of {total}</Text>
      {:else if total > 0}
        <Text size="small" color="muted">{total}</Text>
      {/if}
    </div>
    {#if description}
      <Text size="small" color="muted">{description}</Text>
    {/if}
  </CardHeader>
  <CardBody>
    {#if summary}
      <div class="mb-3">{@render summary()}</div>
    {/if}
    {#if total === 0}
      <Text color="muted" size="small">{empty}</Text>
    {:else}
      <div class="overflow-x-auto">{@render children()}</div>
    {/if}
  </CardBody>
</Card>
