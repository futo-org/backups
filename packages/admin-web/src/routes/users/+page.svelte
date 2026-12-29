<script lang="ts">
  import { page } from '$app/state';
  import { listUsers, type SortOrder, type UserDto, type UserSortField } from '$lib/api/fetch-client';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import LoadMore from '$lib/components/LoadMore.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { CursorList } from '$lib/utils/cursor-list.svelte';
  import { formatDateTime, formatRelative } from '$lib/utils/format';
  import { pickParam, setSearchParams } from '$lib/utils/search-params';
  import { Input, Link, Select, Table, TableBody, TableCell, TableHeader, TableHeading, TableRow } from '@immich/ui';
  import { mdiMagnify } from '@mdi/js';
  import { onDestroy, untrack } from 'svelte';
  import UserStatusBadge from './UserStatusBadge.svelte';

  const SEARCH_DEBOUNCE_MS = 300;

  const sortOptions = [
    { value: 'createdAt:desc', label: 'Newest first' },
    { value: 'createdAt:asc', label: 'Oldest first' },
    { value: 'email:asc', label: 'Email A–Z' },
    { value: 'email:desc', label: 'Email Z–A' },
  ] as const;
  type SortValue = (typeof sortOptions)[number]['value'];
  const DEFAULT_SORT: SortValue = 'createdAt:desc';

  const urlQuery = $derived((page.url.searchParams.get('q') ?? '').trim());
  const urlSort = $derived(
    pickParam(
      page.url.searchParams.get('sort'),
      sortOptions.map((option) => option.value),
    ) ?? DEFAULT_SORT,
  );

  let search = $state(untrack(() => urlQuery));
  let query = $state('');
  let sort = $state<SortValue>(DEFAULT_SORT);
  let timer: ReturnType<typeof setTimeout> | undefined;

  const list = new CursorList<UserDto>((cursor) => {
    const [field, order] = sort.split(':') as [UserSortField, SortOrder];
    return listUsers({ cursor, limit: '100', q: query || undefined, sort: field, order });
  }, 'Failed to load users');

  $effect(() => {
    const next = urlQuery;
    const nextSort = urlSort;
    untrack(() => {
      if (search.trim() !== next) {
        clearTimeout(timer);
        search = next;
      }
      query = next;
      sort = nextSort;
      void list.reload();
    });
  });

  onDestroy(() => clearTimeout(timer));

  const applySearch = async () => {
    const next = search.trim();
    if (next === urlQuery) {
      return;
    }
    await setSearchParams({ q: next });
  };

  const onSearchInput = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void applySearch(), SEARCH_DEBOUNCE_MS);
  };

  const onSortChange = (value: SortValue) => setSearchParams({ sort: value === DEFAULT_SORT ? undefined : value });
</script>

<PageHeader title="Users" description="Everyone who has signed in, with their account status." />

<div class="mb-4 flex flex-wrap items-center gap-2">
  <div class="w-full max-w-md">
    <Input
      type="search"
      bind:value={search}
      oninput={onSearchInput}
      leadingIcon={mdiMagnify}
      placeholder="Search by email, name or exact sub"
      aria-label="Search users"
    />
  </div>
  <div class="w-44">
    <Select options={[...sortOptions]} value={urlSort} onChange={onSortChange} title="Sort users" />
  </div>
</div>

{#if list.items.length === 0}
  <EmptyState
    loading={list.pending || list.loading}
    failed={list.failed}
    onRetry={() => list.reload()}
    message={query ? 'No users match this search.' : 'No users yet.'}
  />
{:else}
  <div class="overflow-x-auto">
    <Table striped spacing="small">
      <TableHeader>
        <TableHeading>Email</TableHeading>
        <TableHeading>Name</TableHeading>
        <TableHeading>Status</TableHeading>
        <TableHeading>Created</TableHeading>
      </TableHeader>
      <TableBody>
        {#each list.items as user (user.id)}
          <TableRow>
            <TableCell class="break-all">
              <Link href="/users/{user.id}">{user.email || user.sub}</Link>
            </TableCell>
            <TableCell>{user.name || '—'}</TableCell>
            <TableCell>
              <UserStatusBadge disabled={user.disabled} deletionRequestedAt={user.deletionRequestedAt} />
            </TableCell>
            <TableCell title={formatDateTime(user.createdAt)}>{formatRelative(user.createdAt)}</TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  </div>
  <LoadMore hasMore={list.hasMore} loading={list.loading} onclick={() => list.more()} />
{/if}
