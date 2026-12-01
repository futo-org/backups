<script lang="ts">
  import { Button } from "@immich/ui";

  type Props = { hasMore: boolean; loading: boolean; onclick: () => void };

  const { hasMore, loading, onclick }: Props = $props();
</script>

{#if hasMore}
  <div class="mt-4 flex justify-center">
    <Button variant="outline" color="secondary" {loading} {onclick}
      >Load more</Button
    >
  </div>
{/if}
