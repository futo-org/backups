<script lang="ts">
  import { deleteSettings, listSettings, type SettingsEntryDto } from '$lib/api/fetch-client';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { formatDateTime, formatRelative } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import {
    Button,
    IconButton,
    modalManager,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeading,
    TableRow,
    toastManager,
  } from '@immich/ui';
  import { mdiDeleteOutline, mdiPencilOutline, mdiPlus } from '@mdi/js';
  import { onMount } from 'svelte';
  import SettingsEditModal from './SettingsEditModal.svelte';
  import { scopeRank } from './settings';

  let settings = $state<SettingsEntryDto[]>([]);
  let loaded = $state(false);
  let failed = $state(false);

  const sorted = $derived(
    settings.toSorted((a, b) => scopeRank(a.scope) - scopeRank(b.scope) || a.scope.localeCompare(b.scope)),
  );

  const load = async () => {
    failed = false;
    try {
      ({ settings } = await listSettings());
      loaded = true;
    } catch (error) {
      failed = !loaded;
      handleError(error, 'Failed to load settings');
    }
  };

  onMount(load);

  const edit = async (entry?: SettingsEntryDto) => {
    const saved = await modalManager.show(SettingsEditModal, { entry });
    if (saved) {
      toastManager.success(`Saved ${saved.scope}`);
      await load();
    }
  };

  const remove = async (entry: SettingsEntryDto) => {
    const confirmed = await modalManager.showDialog({
      title: 'Delete settings scope',
      prompt: `Delete ${entry.scope}? Clients fall back to the broader scope or the built-in defaults.`,
      confirmText: 'Delete',
      confirmColor: 'danger',
    });
    if (!confirmed) {
      return;
    }
    try {
      await deleteSettings(entry.scope);
      settings = settings.filter((item) => item.scope !== entry.scope);
      toastManager.success('Deleted');
    } catch (error) {
      handleError(error, 'Failed to delete the settings scope');
    }
  };
</script>

<PageHeader
  title="Settings"
  description="Client config overrides served by /meta: global merges over the defaults, site:<code> and cluster:<code> ride along with their site and cluster."
>
  {#snippet actions()}
    <Button leadingIcon={mdiPlus} onclick={() => edit()}>Add scope</Button>
  {/snippet}
</PageHeader>

{#if sorted.length === 0}
  <EmptyState
    loading={!loaded && !failed}
    {failed}
    onRetry={load}
    message="No settings overrides; clients use the built-in defaults."
  />
{:else}
  <div class="overflow-x-auto">
    <Table striped spacing="small">
      <TableHeader>
        <TableHeading>Scope</TableHeading>
        <TableHeading>Value</TableHeading>
        <TableHeading>Updated</TableHeading>
        <TableHeading class="w-24"><span class="sr-only">Actions</span></TableHeading>
      </TableHeader>
      <TableBody>
        {#each sorted as entry (entry.scope)}
          <TableRow>
            <TableCell class="font-mono">{entry.scope}</TableCell>
            <TableCell>
              <pre class="text-left font-mono text-sm whitespace-pre-wrap">{JSON.stringify(entry.value, null, 2)}</pre>
            </TableCell>
            <TableCell title={formatDateTime(entry.updatedAt)}>{formatRelative(entry.updatedAt)}</TableCell>
            <TableCell>
              <IconButton
                icon={mdiPencilOutline}
                aria-label="Edit {entry.scope}"
                variant="ghost"
                color="secondary"
                size="small"
                onclick={() => edit(entry)}
              />
              <IconButton
                icon={mdiDeleteOutline}
                aria-label="Delete {entry.scope}"
                variant="ghost"
                color="danger"
                size="small"
                onclick={() => remove(entry)}
              />
            </TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  </div>
{/if}
