<script lang="ts">
  import { Button, Heading, Section, Text } from '@better-svelte-email/components';
  import type { StorageGrantEmailProps } from '../index';
  import ButtonFallback from '../lib/button-fallback.svelte';
  import Layout from '../lib/layout.svelte';

  let { intro, allowance, terms, expires, familyNotice, note, action }: StorageGrantEmailProps = $props();
</script>

<Layout preview={allowance}>
  <Text>{intro}</Text>
  {#if familyNotice}
    <Text>{familyNotice}</Text>
  {/if}
  <Section class="my-4 rounded-xl bg-neutral-100 px-5 py-4">
    <Heading as="h2" class="m-0 text-lg font-semibold">{allowance}</Heading>
    <Text class="my-2">{terms}</Text>
    <Text class="m-0">{expires}</Text>
  </Section>
  <Text>{note}</Text>
  <Section class="my-8 text-center">
    <Button href={action.href} class="rounded-lg bg-primary px-6 py-3 text-base font-medium text-white">
      {action.label}
    </Button>
  </Section>
  <ButtonFallback href={action.href} />
</Layout>
