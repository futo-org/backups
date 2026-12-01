<script lang="ts">
  import Layout from '../lib/layout.svelte';

  let {
    preview,
    html,
    unsubscribeUrl,
    postalAddress,
  }: { preview: string; html: string; unsubscribeUrl?: string; postalAddress?: string } = $props();
</script>

<Layout {preview} {unsubscribeUrl} {postalAddress}>
  {@html html}
</Layout>
