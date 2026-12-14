<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import {
    getStats,
    listRepositories,
    type RepositoryAdminDto,
    type RepositorySortField,
    type SortOrder,
  } from '$lib/api/fetch-client';
  import BooleanBadge from '$lib/components/BooleanBadge.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import LoadMore from '$lib/components/LoadMore.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { CursorList } from '$lib/utils/cursor-list.svelte';
  import { formatBytes, formatDateTime, formatRelative } from '$lib/utils/format';
  import { pickParam, setSearchParams } from '$lib/utils/search-params';
  import {
    Badge,
    Button,
    IconButton,
    Input,
    Link,
    modalManager,
    Select,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeading,
    TableRow,
    toastManager,
  } from '@immich/ui';
  import { mdiFilterOutline, mdiMagnify, mdiPlus } from '@mdi/js';
  import { onDestroy, onMount, untrack } from 'svelte';
  import BackupStatusBadge from './BackupStatusBadge.svelte';
  import RepositoryCreateModal from './RepositoryCreateModal.svelte';

  type Query = NonNullable<Parameters<typeof listRepositories>[0]>;

  const SEARCH_DEBOUNCE_MS = 300;
  const ANY = 'any';

  const connectionTypes = ['immich', 'standalone', 'restic', 'macos', 'windows', 'linux'] as const;
  const statuses = ['complete', 'warn', 'failed', 'incomplete', 'cancelled', 'skipped', 'none'] as const;
  const wormValues = ['true', 'false'] as const;
  const sortOptions = [
    { value: 'name:asc', label: 'Name A–Z' },
    { value: 'name:desc', label: 'Name Z–A' },
    { value: 'size:desc', label: 'Largest first' },
    { value: 'size:asc', label: 'Smallest first' },
    { value: 'lastBackup:desc', label: 'Latest backup first' },
    { value: 'lastBackup:asc', label: 'Stalest backup first' },
  ] as const;
  type SortValue = (typeof sortOptions)[number]['value'];
  const DEFAULT_SORT: SortValue = 'name:asc';

  const params = $derived(page.url.searchParams);
  const userId = $derived(params.get('userId') ?? undefined);
  const urlQuery = $derived((params.get('q') ?? '').trim());
  const connectionType = $derived(pickParam(params.get('connectionType'), connectionTypes));
  const siteCode = $derived(params.get('siteCode') || undefined);
  const status = $derived(pickParam(params.get('status'), statuses));
  const worm = $derived(pickParam(params.get('worm'), wormValues));
  const sort = $derived(
    pickParam(
      params.get('sort'),
      sortOptions.map((option) => option.value),
    ) ?? DEFAULT_SORT,
  );
  const filtered = $derived(
    !!(userId || urlQuery || connectionType || siteCode || status || worm || sort !== DEFAULT_SORT),
  );

  let search = $state(untrack(() => urlQuery));
  let siteCodes = $state<string[]>([]);
  let query: Query = {};
  let timer: ReturnType<typeof setTimeout> | undefined;

  const list = new CursorList<RepositoryAdminDto>(
    (cursor) => listRepositories({ ...query, cursor, limit: '100' }),
    'Failed to load repositories',
  );

  $effect(() => {
    const [field, order] = sort.split(':') as [RepositorySortField, SortOrder];
    const next: Query = {
      userId,
      q: urlQuery || undefined,
      connectionType,
      siteCode,
      status,
      worm,
      sort: field,
      order,
    };
    untrack(() => {
      if (search.trim() !== urlQuery) {
        clearTimeout(timer);
        search = urlQuery;
      }
      query = next;
      void list.reload();
    });
  });

  onMount(async () => {
    try {
      siteCodes = (await getStats()).repositories.siteCodes;
    } catch (error) {
      console.error(error);
    }
  });

  onDestroy(() => clearTimeout(timer));

  const ownerLabel = $derived(list.items[0]?.user.email ?? userId);

  const onSearchInput = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const next = search.trim();
      if (next !== urlQuery) {
        void setSearchParams({ q: next });
      }
    }, SEARCH_DEBOUNCE_MS);
  };

  const setFilter = (key: string) => (value: string) => setSearchParams({ [key]: value === ANY ? undefined : value });

  const filterByOwner = (ownerId: string) => setSearchParams({ userId: ownerId });

  const clearFilters = () => goto('/repositories', { replaceState: true, noScroll: true });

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

<div class="mb-4 flex flex-wrap items-center gap-2">
  <div class="w-full max-w-xs">
    <Input
      type="search"
      bind:value={search}
      oninput={onSearchInput}
      leadingIcon={mdiMagnify}
      placeholder="Search name or owner email"
      aria-label="Search repositories"
    />
  </div>
  <div class="w-40">
    <Select
      title="Connection type"
      options={[{ value: ANY, label: 'Any type' }, ...connectionTypes.map((value) => ({ value }))]}
      value={connectionType ?? ANY}
      onChange={setFilter('connectionType')}
    />
  </div>
  <div class="w-40">
    <Select
      title="Site"
      options={[{ value: ANY, label: 'Any site' }, ...siteCodes.map((value) => ({ value }))]}
      value={siteCode ?? ANY}
      onChange={setFilter('siteCode')}
    />
  </div>
  <div class="w-44">
    <Select
      title="Last backup status"
      options={[
        { value: ANY, label: 'Any status' },
        ...statuses.map((value) => ({ value, label: value === 'none' ? 'never backed up' : value })),
      ]}
      value={status ?? ANY}
      onChange={setFilter('status')}
    />
  </div>
  <div class="w-36">
    <Select
      title="WORM"
      options={[
        { value: ANY, label: 'WORM or not' },
        { value: 'true', label: 'WORM' },
        { value: 'false', label: 'Not WORM' },
      ]}
      value={worm ?? ANY}
      onChange={setFilter('worm')}
    />
  </div>
  <div class="w-48">
    <Select
      title="Sort repositories"
      options={[...sortOptions]}
      value={sort}
      onChange={(value) => setSearchParams({ sort: value === DEFAULT_SORT ? undefined : value })}
    />
  </div>
  {#if filtered}
    <Button variant="ghost" size="small" onclick={clearFilters}>Clear</Button>
  {/if}
</div>

{#if userId}
  <div class="mb-4">
    <Badge color="primary" onClose={() => void setSearchParams({ userId: undefined })}>Owner: {ownerLabel}</Badge>
  </div>
{/if}

{#if list.items.length === 0}
  <EmptyState
    loading={list.pending || list.loading}
    failed={list.failed}
    onRetry={() => list.reload()}
    message={filtered ? 'No repositories match these filters.' : 'No repositories yet.'}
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
