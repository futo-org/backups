<script lang="ts">
  import "./layout.css";
  import favicon from "$lib/assets/favicon.svg";

  import {
    configureYucca,
    YuccaContext,
  } from "@futo-org/backups-orchestrator-ui";
  import { toastManager } from "@immich/ui";

  configureYucca({ api: "customer", language: "en" });

  toastManager.setOptions({ class: "pointer-events-auto" });

  const { children } = $props();
</script>

<svelte:head>
  <title>FUTO Backups</title>
  <link rel="icon" href={favicon} />
</svelte:head>
<YuccaContext>
  {@render children()}
</YuccaContext>
