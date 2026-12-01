<script lang="ts">
  import { Button, Link, Section, Text } from '@better-svelte-email/components';
  import Layout from '../lib/layout.svelte';

  let { ownerName, inviteUrl }: { ownerName: string; inviteUrl: string } = $props();
</script>

<Layout preview="{ownerName} invited you to their FUTO Backups family">
  <Text>Hello,</Text>
  <Text>
    {ownerName} invited you to join their family on FUTO Backups. They pay for the storage your backups use, and your backups
    stay yours: they are encrypted end-to-end with a key only you control, and nobody in the family, including
    {ownerName}, can see them.
  </Text>
  <Text>Sign in with your FUTO account, or create one, to accept the invitation.</Text>
  <Section class="my-8 text-center">
    <Button href={inviteUrl} class="rounded-lg bg-primary px-6 py-3 text-base font-medium text-white">
      Join the family
    </Button>
  </Section>
  <Text class="text-sm text-subtle">
    If the button doesn't work, open <Link href={inviteUrl}>{inviteUrl}</Link>. If you weren't expecting this, you can
    ignore this email.
  </Text>
</Layout>
