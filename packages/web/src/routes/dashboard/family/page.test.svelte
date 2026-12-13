<script lang="ts">
  import { TooltipProvider } from "@immich/ui";
  import type { ComponentProps } from "svelte";
  import FamilyPage from "./+page.svelte";

  const props: ComponentProps<typeof FamilyPage> = $props();
</script>

<TooltipProvider>
  <FamilyPage {...props} />
</TooltipProvider>
