<script lang="ts">
  import { goto } from '$app/navigation';
  import { listTestingGroups, type TestingGroupDto } from '$lib/api/fetch-client';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { formatDateTime, formatNumber, formatRelative } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import {
    Button,
    Link,
    modalManager,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeading,
    TableRow,
    Text,
    toastManager,
  } from '@immich/ui';
  import { mdiPlus } from '@mdi/js';
  import { onMount } from 'svelte';
  import TestingGroupFormModal from './TestingGroupFormModal.svelte';
  import TestingGroupScope from './TestingGroupScope.svelte';

  let groups = $state<TestingGroupDto[]>([]);
  let loaded = $state(false);
  let failed = $state(false);

  const load = async () => {
    failed = false;
    try {
      ({ items: groups } = await listTestingGroups());
      loaded = true;
    } catch (error) {
      failed = !loaded;
      handleError(error, 'Failed to load testing groups');
    }
  };

  onMount(load);

  const create = async () => {
    const group = await modalManager.show(TestingGroupFormModal, {});
    if (group) {
      toastManager.success(`Created ${group.name}`);
      await goto(`/testing-groups/${group.id}`);
    }
  };
</script>

<PageHeader
  title="Testing groups"
  description="Early adopters and testers. Members get the group's feature flags unless a per-user override says otherwise."
>
  {#snippet actions()}
    <Button leadingIcon={mdiPlus} onclick={create}>Create</Button>
  {/snippet}
</PageHeader>

{#if groups.length === 0}
  <EmptyState loading={!loaded && !failed} {failed} onRetry={load} message="No testing groups yet." />
{:else}
  <div class="overflow-x-auto">
    <Table striped spacing="small">
      <TableHeader>
        <TableHeading>Name</TableHeading>
        <TableHeading>Scope</TableHeading>
        <TableHeading>Members</TableHeading>
        <TableHeading>Created</TableHeading>
      </TableHeader>
      <TableBody>
        {#each groups as group (group.id)}
          <TableRow>
            <TableCell>
              <div class="flex flex-col">
                <Link href="/testing-groups/{group.id}" class="break-all">{group.name}</Link>
                {#if group.description}
                  <Text size="small" color="muted">{group.description}</Text>
                {/if}
              </div>
            </TableCell>
            <TableCell><TestingGroupScope {group} /></TableCell>
            <TableCell>{formatNumber(group.memberCount)}</TableCell>
            <TableCell title={formatDateTime(group.createdAt)}>{formatRelative(group.createdAt)}</TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  </div>
{/if}
