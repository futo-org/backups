<script lang="ts">
  import { Button, Link, Section, Text } from '@better-svelte-email/components';
  import Layout from '../lib/layout.svelte';

  let {
    outcome,
    recovered,
    repositoryName,
    connectionName,
    finishedAt,
    duration,
    dashboardUrl,
    settingsUrl,
  }: {
    outcome: 'success' | 'warning' | 'failure';
    recovered: boolean;
    repositoryName: string;
    connectionName: string;
    finishedAt: string;
    duration: string;
    dashboardUrl: string;
    settingsUrl: string;
  } = $props();

  const headline = $derived(
    {
      failure: 'Your backup failed',
      warning: 'Your backup completed with warnings',
      success: recovered ? 'Your backups are working again' : 'Your backup completed',
    }[outcome],
  );
  const color = $derived({ failure: 'text-danger', warning: 'text-warning', success: 'text-success' }[outcome]);
</script>

<Layout preview="{headline}: {repositoryName}">
  <Text class="text-lg font-semibold {color}">{headline}</Text>
  <Section class="my-6 rounded-xl bg-neutral-100 px-5 py-4">
    <Text class="m-0"><strong>Repository:</strong> {repositoryName}</Text>
    <Text class="m-0"><strong>Connection:</strong> {connectionName}</Text>
    <Text class="m-0"><strong>Finished:</strong> {finishedAt}</Text>
    <Text class="m-0"><strong>Duration:</strong> {duration}</Text>
  </Section>
  {#if outcome === 'failure'}
    <Text>
      Nothing new was saved by this run. Your earlier backups are untouched. Check the logs of the app that runs your
      backups; the next scheduled run will try again.
    </Text>
  {:else if outcome === 'warning'}
    <Text>
      The backup finished but reported problems, such as files that could not be read and were skipped. Check the logs
      of the app that runs your backups for details.
    </Text>
  {/if}
  <Section class="my-8 text-center">
    <Button href={dashboardUrl} class="rounded-lg bg-primary px-6 py-3 text-base font-medium text-white">
      View your backups
    </Button>
  </Section>
  <Text class="text-sm text-subtle">
    You get this email because of your notification settings.
    <Link href={settingsUrl}>Change which backup emails you receive</Link>.
  </Text>
</Layout>
