<script lang="ts">
  import { listRepositories, type BackupStatus, type RepositoryAdminDto } from '$lib/api/fetch-client';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import LoadMore from '$lib/components/LoadMore.svelte';
  import { CursorList } from '$lib/utils/cursor-list.svelte';
  import { formatBytes, formatDateTime, formatRelative } from '$lib/utils/format';
  import {
    Badge,
    Link,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeading,
    TableRow,
    type Color,
  } from '@immich/ui';
  import { onMount } from 'svelte';
  import UserSection from './UserSection.svelte';

  type Props = { userId: string; class?: string };

  const { userId, class: className }: Props = $props();

  const statusColors: Record<BackupStatus, Color> = {
    complete: 'success',
    warn: 'warning',
    failed: 'danger',
    incomplete: 'secondary',
    cancelled: 'secondary',
    skipped: 'secondary',
  };

  const list = new CursorList<RepositoryAdminDto>(
    (cursor) => listRepositories({ cursor, limit: '50', userId }),
    'Failed to load repositories',
  );

  onMount(() => list.reload());
</script>

<UserSection title="Repositories" class={className}>
  {#if list.items.length === 0}
    <EmptyState loading={list.pending} failed={list.failed} onRetry={() => list.reload()} message="No repositories." />
  {:else}
    <div class="overflow-x-auto">
      <Table striped spacing="small">
        <TableHeader>
          <TableHeading>Name</TableHeading>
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
              <TableCell><Badge size="small" color="info">{repository.connectionType}</Badge></TableCell>
              <TableCell class="font-mono">{repository.siteCode} / {repository.storageClusterCode}</TableCell>
              <TableCell>{formatBytes(repository.metrics.sizeBytes)}</TableCell>
              <TableCell>
                <div class="flex flex-wrap items-center gap-2">
                  <span title={formatDateTime(repository.metrics.lastBackup)}
                    >{formatRelative(repository.metrics.lastBackup)}</span
                  >
                  {#if repository.metrics.lastBackupStatus}
                    <Badge size="small" color={statusColors[repository.metrics.lastBackupStatus]}
                      >{repository.metrics.lastBackupStatus}</Badge
                    >
                  {/if}
                </div>
              </TableCell>
              <TableCell>
                {#if repository.worm}
                  <Badge size="small" color="warning">WORM</Badge>
                {:else}
                  —
                {/if}
              </TableCell>
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </div>
    <LoadMore hasMore={list.hasMore} loading={list.loading} onclick={() => list.more()} />
  {/if}
</UserSection>
