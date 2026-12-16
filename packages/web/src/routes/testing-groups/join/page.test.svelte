<script lang="ts">
  import { TooltipProvider } from "@immich/ui";
  import type { ComponentProps } from "svelte";
  import JoinPage from "./+page.svelte";

  const props: ComponentProps<typeof JoinPage> = $props();
</script>

<TooltipProvider>
  <JoinPage {...props} />
</TooltipProvider>
