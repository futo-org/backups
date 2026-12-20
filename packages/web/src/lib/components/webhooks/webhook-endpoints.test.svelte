<script lang="ts">
  import { TooltipProvider } from "@immich/ui";
  import type { ComponentProps } from "svelte";
  import WebhookEndpoints from "./WebhookEndpoints.svelte";

  const props: ComponentProps<typeof WebhookEndpoints> = $props();
</script>

<TooltipProvider>
  <WebhookEndpoints {...props} />
</TooltipProvider>
