<script lang="ts">
  import { TooltipProvider } from "@immich/ui";
  import type { ComponentProps } from "svelte";
  import ApiTokensPage from "./+page.svelte";

  const props: ComponentProps<typeof ApiTokensPage> = $props();
</script>

<TooltipProvider>
  <ApiTokensPage {...props} />
</TooltipProvider>
