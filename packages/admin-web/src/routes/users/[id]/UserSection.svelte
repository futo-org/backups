<script lang="ts">
  import { Card, CardBody, CardHeader, CardTitle } from '@immich/ui';
  import type { Snippet } from 'svelte';

  type Props = {
    title: string;
    class?: string;
    actions?: Snippet;
    children: Snippet;
  };

  const { title, class: className, actions, children }: Props = $props();
</script>

<Card class={className}>
  <CardHeader>
    <div class="flex flex-wrap items-center justify-between gap-2">
      <CardTitle tag="h2">{title}</CardTitle>
      {#if actions}
        <div class="flex flex-wrap gap-2">{@render actions()}</div>
      {/if}
    </div>
  </CardHeader>
  <CardBody>{@render children()}</CardBody>
</Card>
