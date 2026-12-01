<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { listRepositories, type RepositoryAdminDto } from '$lib/api/fetch-client';
  import BooleanBadge from '$lib/components/BooleanBadge.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import LoadMore from '$lib/components/LoadMore.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { CursorList } from '$lib/utils/cursor-list.svelte';
  import { formatBytes, formatDateTime, formatRelative } from '$lib/utils/format';
  import {
    Badge,
    Button,
    IconButton,
    Link,
    modalManager,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeading,
    TableRow,
    toastManager,
  } from '@immich/ui';
  import { mdiFilterOutline, mdiPlus } from '@mdi/js';
  import BackupStatusBadge from './BackupStatusBadge.svelte';
  import RepositoryCreateModal from './RepositoryCreateModal.svelte';

  const userId = $derived(page.url.searchParams.get('userId') ?? undefined);

  const list = $derived(
    new CursorList<RepositoryAdminDto>(
      (cursor) => listRepositories({ cursor, limit: '100', userId }),
      'Failed to load repositories',
    ),
  );

  $effect(() => {
    void list.reload();
  });

  const ownerLabel = $derived(list.items[0]?.user.email ?? userId);

  const filterByOwner = (ownerId: string) => goto(`/repositories?userId=${encodeURIComponent(ownerId)}`);

  const clearFilter = () => goto('/repositories');

  const create = async () => {
    const repository = await modalManager.show(RepositoryCreateModal, {
      userId,
    });
    if (repository) {
      toastManager.success(`Created ${repository.name}`);
      await goto(`/repositories/${repository.id}`);
    }
  };
</script>

<PageHeader title="Repositories" description="Every restic repository across all users and connections.">
  {#snippet actions()}
    <Button leadingIcon={mdiPlus} onclick={create}>Create</Button>
  {/snippet}
</PageHeader>

{#if userId}
  <div class="mb-4">
    <Badge color="primary" onClose={() => void clearFilter()}>Owner: {ownerLabel}</Badge>
  </div>
{/if}

{#if list.items.length === 0}
  <EmptyState
    loading={list.pending || list.loading}
    failed={list.failed}
    onRetry={() => list.reload()}
    message={userId ? 'This user has no repositories.' : 'No repositories yet.'}
  />
{:else}
  <div class="overflow-x-auto">
    <Table striped spacing="small">
      <TableHeader>
        <TableHeading>Name</TableHeading>
        <TableHeading>Owner</TableHeading>
        <TableHeading>Connection</TableHeading>
        <TableHeading>Site / cluster</TableHeading>
        <TableHeading>Size</TableHeading>
        <TableHeading>Last backup</TableHeading>
        <TableHeading>WORM</TableHeading>
      </TableHeader>
      <TableBody>
        {#each list.items as repository (repository.id)}
          <TableRow>
            <TableCell class="break-all">
              <Link href="/repositories/{repository.id}">{repository.name}</Link>
            </TableCell>
            <TableCell class="break-all">
              <Link href="/users/{repository.user.id}">{repository.user.email}</Link>
              {#if !userId}
                <IconButton
                  icon={mdiFilterOutline}
                  aria-label="Only show repositories of {repository.user.email}"
                  variant="ghost"
                  color="secondary"
                  size="small"
                  onclick={() => filterByOwner(repository.user.id)}
                />
              {/if}
            </TableCell>
            <TableCell>{repository.connectionType}</TableCell>
            <TableCell class="font-mono">{repository.siteCode} / {repository.storageClusterCode}</TableCell>
            <TableCell>{formatBytes(repository.metrics.sizeBytes)}</TableCell>
            <TableCell title={formatDateTime(repository.metrics.lastBackup)}>
              <div class="flex items-center gap-2">
                <BackupStatusBadge status={repository.metrics.lastBackupStatus} />
                {#if repository.metrics.lastBackup}
                  <span>{formatRelative(repository.metrics.lastBackup)}</span>
                {/if}
              </div>
            </TableCell>
            <TableCell><BooleanBadge value={repository.worm} yes="WORM" no="No" /></TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  </div>
  <LoadMore hasMore={list.hasMore} loading={list.loading} onclick={() => list.more()} />
{/if}
