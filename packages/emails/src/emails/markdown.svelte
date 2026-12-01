<script lang="ts">
  import Layout from '../lib/layout.svelte';

  let { preview, html }: { preview: string; html: string } = $props();
</script>

<Layout {preview}>
  {@html html}
</Layout>
