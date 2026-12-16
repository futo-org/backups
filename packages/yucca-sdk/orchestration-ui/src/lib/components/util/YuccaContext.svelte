<script lang="ts">
  import { TooltipProvider } from "@immich/ui";
  import { QueryClientProvider } from "@tanstack/svelte-query";
  import { onMount, type Snippet } from "svelte";

  type Props = {
    children: Snippet;
  };

  const { children }: Props = $props();

  import { queryClient } from "$lib/query-client";
  import { loadFeatures } from "$lib/services/feature.service.svelte";

  onMount(() => void loadFeatures());
</script>

<QueryClientProvider client={queryClient}>
  <TooltipProvider>
    {@render children()}
  </TooltipProvider>
</QueryClientProvider>
