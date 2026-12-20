<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { onMount } from 'svelte';

  onMount(() => {
    void goto('/billing/free-storage' + page.url.search, { replaceState: true });
  });
</script>
