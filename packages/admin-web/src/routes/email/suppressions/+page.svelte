<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { listEmailSuppressions, removeEmailSuppression, type EmailSuppressionDto } from '$lib/api/fetch-client';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import LoadMore from '$lib/components/LoadMore.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { CursorList } from '$lib/utils/cursor-list.svelte';
  import { formatDateTime, formatRelative } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import {
    Badge,
    Button,
    IconButton,
    Input,
    modalManager,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeading,
    TableRow,
    toastManager,
  } from '@immich/ui';
  import { mdiDeleteOutline, mdiMagnify, mdiPlus } from '@mdi/js';
  import { onDestroy, untrack } from 'svelte';
  import SuppressionAddModal from './SuppressionAddModal.svelte';

  const urlQuery = $derived((page.url.searchParams.get('q') ?? '').trim());

  let search = $state(untrack(() => urlQuery));
  let query = $state('');
  let timer: ReturnType<typeof setTimeout> | undefined;

  const list = new CursorList<EmailSuppressionDto>(
    (cursor) => listEmailSuppressions({ cursor, limit: '100', q: query || undefined }),
    'Failed to load suppressions',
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

  const onSearchInput = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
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
    }, 300);
  };

  const reasonColor = { unsubscribed: 'secondary', complained: 'warning', bounced: 'danger' } as const;
  const reasonScope = { unsubscribed: 'No marketing', complained: 'No marketing', bounced: 'No email' } as const;

  const add = async () => {
    if (await modalManager.show(SuppressionAddModal)) {
      toastManager.success('Address suppressed');
      await list.reload();
    }
  };

  const remove = async (suppression: EmailSuppressionDto) => {
    const confirmed = await modalManager.showDialog({
      title: 'Remove suppression',
      prompt:
        suppression.reason === 'bounced'
          ? `Allow email to ${suppression.email} again? It bounced before; only do this if the mailbox works now.`
          : `Send marketing email to ${suppression.email} again? Only do this if they asked to be resubscribed.`,
      confirmText: 'Remove',
      confirmColor: 'danger',
    });
    if (!confirmed) {
      return;
    }
    try {
      await removeEmailSuppression(suppression.id);
      list.items = list.items.filter((item) => item.id !== suppression.id);
      toastManager.success('Suppression removed');
    } catch (error) {
      handleError(error, 'Failed to remove the suppression');
    }
  };
</script>

<PageHeader
  title="Suppressions"
  description="Addresses left out of campaigns: unsubscribes and spam complaints skip marketing; hard bounces skip everything."
>
  {#snippet actions()}
    <Button leadingIcon={mdiPlus} onclick={add}>Suppress address</Button>
  {/snippet}
</PageHeader>

<div class="mb-4 max-w-md">
  <Input
    type="search"
    bind:value={search}
    oninput={onSearchInput}
    leadingIcon={mdiMagnify}
    placeholder="Search by email"
    aria-label="Search suppressions"
  />
</div>

{#if list.items.length === 0}
  <EmptyState
    loading={list.pending || list.loading}
    failed={list.failed}
    onRetry={() => list.reload()}
    message={query ? 'No suppressed address matches.' : 'No suppressed addresses.'}
  />
{:else}
  <div class="overflow-x-auto">
    <Table striped spacing="small">
      <TableHeader>
        <TableHeading>Email</TableHeading>
        <TableHeading>Reason</TableHeading>
        <TableHeading>Effect</TableHeading>
        <TableHeading>Source</TableHeading>
        <TableHeading>Note</TableHeading>
        <TableHeading>Added</TableHeading>
        <TableHeading class="w-12"><span class="sr-only">Actions</span></TableHeading>
      </TableHeader>
      <TableBody>
        {#each list.items as suppression (suppression.id)}
          <TableRow>
            <TableCell class="break-all">{suppression.email}</TableCell>
            <TableCell
              ><Badge size="small" color={reasonColor[suppression.reason]}>{suppression.reason}</Badge></TableCell
            >
            <TableCell>{reasonScope[suppression.reason]}</TableCell>
            <TableCell class="break-all">{suppression.source}</TableCell>
            <TableCell class="text-sm break-words">{suppression.detail ?? '—'}</TableCell>
            <TableCell title={formatDateTime(suppression.createdAt)}>{formatRelative(suppression.createdAt)}</TableCell>
            <TableCell>
              <IconButton
                icon={mdiDeleteOutline}
                aria-label="Remove suppression for {suppression.email}"
                variant="ghost"
                color="danger"
                size="small"
                onclick={() => remove(suppression)}
              />
            </TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  </div>
  <LoadMore hasMore={list.hasMore} loading={list.loading} onclick={() => list.more()} />
{/if}
