<script lang="ts">
  import { TooltipProvider } from "@immich/ui";
  import type { ComponentProps } from "svelte";
  import SessionsPage from "./+page.svelte";

  const props: ComponentProps<typeof SessionsPage> = $props();
</script>

<TooltipProvider>
  <SessionsPage {...props} />
</TooltipProvider>
