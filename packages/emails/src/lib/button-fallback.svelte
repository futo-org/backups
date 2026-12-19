<script lang="ts">
  import { Text } from '@better-svelte-email/components';
  import TextLink from './text-link.svelte';

  let { href }: { href: string } = $props();
</script>

<Text class="text-sm text-subtle" style="overflow-wrap: anywhere;">
  If the button doesn't work, open <TextLink {href}>{href}</TextLink>.
</Text>
