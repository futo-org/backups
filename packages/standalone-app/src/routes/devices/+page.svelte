<script lang="ts">
  const { data } = $props();
</script>

<svelte:head><title>Devices · FUTO Backups</title></svelte:head>

{#if data.devices}
  <iframe title="iPhone and iPad backups" src="/api/device-backups/" class="w-full border-0" style="height: calc(100dvh - 7rem); min-height: 28rem"></iframe>
{:else}
  <p>Device backups require the built-in database and a standalone container with Devices enabled.</p>
{/if}
