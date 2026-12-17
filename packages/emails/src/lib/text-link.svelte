<script lang="ts">
  import { Link } from '@better-svelte-email/components';
  import type { Snippet } from 'svelte';

  let { href, children }: { href: string; children: Snippet } = $props();
</script>

<Link {href} class="text-link underline">{@render children()}</Link>
