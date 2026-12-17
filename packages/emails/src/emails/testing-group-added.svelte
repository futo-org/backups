<script lang="ts">
  import { Button, Link, Section, Text } from '@better-svelte-email/components';
  import Layout from '../lib/layout.svelte';

  let { groupName, dashboardUrl }: { groupName: string; dashboardUrl: string } = $props();
</script>

<Layout preview="You're now part of {groupName} on FUTO Backups">
  <Text>Hello,</Text>
  <Text>
    You've been added to {groupName}, a FUTO Backups testing group. You now have early access to features we are still
    testing, so you may run into rough edges before everyone else does.
  </Text>
  <Text>The new features are already turned on for your account.</Text>
  <Section class="my-8 text-center">
    <Button href={dashboardUrl} class="rounded-lg bg-primary px-6 py-3 text-base font-medium text-white">
      Open FUTO Backups
    </Button>
  </Section>
  <Text class="text-sm text-subtle">
    If the button doesn't work, open <Link href={dashboardUrl}>{dashboardUrl}</Link>.
  </Text>
</Layout>
