<script lang="ts">
  import { listFeatures, type FeatureFlagDefDto } from '$lib/api/fetch-client';
  import BooleanBadge from '$lib/components/BooleanBadge.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { formatNumber } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import { Badge, Link, Table, TableBody, TableCell, TableHeader, TableHeading, TableRow } from '@immich/ui';
  import { onMount } from 'svelte';
  import { stageColor } from './stage';

  let flags = $state<FeatureFlagDefDto[]>([]);
  let loaded = $state(false);
  let failed = $state(false);

  const load = async () => {
    failed = false;
    try {
      ({ flags } = await listFeatures());
      loaded = true;
    } catch (error) {
      failed = !loaded;
      handleError(error, 'Failed to load feature flags');
    }
  };

  onMount(load);
</script>

<PageHeader
  title="Feature flags"
  description="The flag registry ships with the code; per-user overrides win over testing groups, which win over the registry default."
/>

{#if flags.length === 0}
  <EmptyState loading={!loaded && !failed} {failed} onRetry={load} message="No feature flags are registered." />
{:else}
  <div class="overflow-x-auto">
    <Table striped spacing="small">
      <TableHeader>
        <TableHeading>Flag</TableHeading>
        <TableHeading>Description</TableHeading>
        <TableHeading>Stage</TableHeading>
        <TableHeading>Default</TableHeading>
        <TableHeading>Overrides</TableHeading>
        <TableHeading>Since</TableHeading>
      </TableHeader>
      <TableBody>
        {#each flags as flag (flag.key)}
          <TableRow>
            <TableCell>
              <Link href="/features/{encodeURIComponent(flag.key)}" class="font-mono">{flag.key}</Link>
            </TableCell>
            <TableCell>{flag.description}</TableCell>
            <TableCell><Badge size="small" color={stageColor(flag.stage)}>{flag.stage}</Badge></TableCell>
            <TableCell><BooleanBadge value={flag.default} yes="On" no="Off" /></TableCell>
            <TableCell>{formatNumber(flag.overrides)}</TableCell>
            <TableCell class="font-mono">{flag.since}</TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  </div>
{/if}
