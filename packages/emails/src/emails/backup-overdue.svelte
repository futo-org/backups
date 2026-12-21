<script lang="ts">
  import { Button, Link, Section, Text } from '@better-svelte-email/components';
  import type { OverdueCause, OverdueRepository } from '../index';
  import Layout from '../lib/layout.svelte';

  let {
    connectionName,
    repositories,
    dashboardUrl,
    settingsUrl,
  }: {
    connectionName: string;
    repositories: OverdueRepository[];
    dashboardUrl: string;
    settingsUrl: string;
  } = $props();

  const headline = $derived(
    repositories.length === 1 ? 'A scheduled backup was missed' : 'Scheduled backups were missed',
  );

  const describe = (cause: OverdueCause) => {
    switch (cause.kind) {
      case 'silent': {
        return cause.lastSeen
          ? `We haven't heard from ${connectionName} since ${cause.lastSeen}.`
          : `We haven't heard from ${connectionName} since it reported its schedule.`;
      }
      case 'running': {
        return `A backup started on ${cause.startedAt} and hasn't finished.`;
      }
      case 'failing': {
        return cause.failures === 1 ? 'The last backup failed.' : `The last ${cause.failures} backups failed.`;
      }
      case 'warning': {
        return 'The last backup finished with warnings. Some files may be missing. Check the backup log and retry.';
      }
      case 'cancelled': {
        return 'The last backup was cancelled.';
      }
      case 'skipped': {
        return cause.skips === 1
          ? 'A scheduled backup was skipped because an earlier one was still queued or running.'
          : `${cause.skips} scheduled backups were skipped because an earlier one was still queued or running.`;
      }
    }
  };

  const silent = $derived(repositories.some(({ cause }) => cause.kind === 'silent'));
</script>

<Layout preview="{headline}: {connectionName}">
  <Text class="text-lg font-semibold text-danger">{headline}</Text>
  <Text>
    {connectionName} expected a backup by now, according to its schedule, but none finished successfully. Your earlier backups
    are untouched.
  </Text>
  {#each repositories as repository (repository.name)}
    <Section class="my-4 rounded-xl bg-neutral-100 px-5 py-4">
      <Text class="m-0"><strong>Repository:</strong> {repository.name}</Text>
      <Text class="m-0">
        <strong>Last successful backup:</strong>
        {repository.lastSuccessfulBackup ?? 'never'}
      </Text>
      <Text class="m-0">{describe(repository.cause)}</Text>
    </Section>
  {/each}
  {#if silent}
    <Text>
      Check that the device is turned on, that the app running your backups is open, and that you're still signed in.
    </Text>
  {:else}
    <Text>Check the logs of the app that runs your backups for details.</Text>
  {/if}
  <Text>We'll email you again once a backup succeeds.</Text>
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
