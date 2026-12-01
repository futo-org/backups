<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { listUsers, type UserDto } from '$lib/api/fetch-client';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import LoadMore from '$lib/components/LoadMore.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { CursorList } from '$lib/utils/cursor-list.svelte';
  import { formatDateTime, formatRelative } from '$lib/utils/format';
  import { Input, Link, Table, TableBody, TableCell, TableHeader, TableHeading, TableRow } from '@immich/ui';
  import { mdiMagnify } from '@mdi/js';
  import { onDestroy, untrack } from 'svelte';
  import UserStatusBadge from './UserStatusBadge.svelte';

  const SEARCH_DEBOUNCE_MS = 300;

  const urlQuery = $derived((page.url.searchParams.get('q') ?? '').trim());

  let search = $state(untrack(() => urlQuery));
  let query = $state('');
  let timer: ReturnType<typeof setTimeout> | undefined;

  const list = new CursorList<UserDto>(
    (cursor) => listUsers({ cursor, limit: '100', q: query || undefined }),
    'Failed to load users',
  );

  $effect(() => {
    const next = urlQuery;
    untrack(() => {
      if (search.trim() !== next) {
        clearTimeout(timer);
        search = next;
      }
      query = next;
      void list.reload();
    });
  });

  onDestroy(() => clearTimeout(timer));

  const applySearch = async () => {
    const next = search.trim();
    if (next === urlQuery) {
      return;
    }
    const url = new URL(page.url);
    if (next) {
      url.searchParams.set('q', next);
    } else {
      url.searchParams.delete('q');
    }
    await goto(url, { replaceState: true, keepFocus: true, noScroll: true });
  };

  const onSearchInput = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void applySearch(), SEARCH_DEBOUNCE_MS);
  };
</script>

<PageHeader title="Users" description="Everyone who has signed in, with their account status." />

<div class="mb-4 max-w-md">
  <Input
    type="search"
    bind:value={search}
    oninput={onSearchInput}
    leadingIcon={mdiMagnify}
    placeholder="Search by email, name or exact sub"
    aria-label="Search users"
  />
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
              <UserStatusBadge disabled={user.disabled} />
            </TableCell>
            <TableCell title={formatDateTime(user.createdAt)}>{formatRelative(user.createdAt)}</TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  </div>
  <LoadMore hasMore={list.hasMore} loading={list.loading} onclick={() => list.more()} />
{/if}
