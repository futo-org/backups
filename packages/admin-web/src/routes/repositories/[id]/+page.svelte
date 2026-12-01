<script lang="ts">
  import { goto } from '$app/navigation';
  import { deleteRepository, getRepository, repositoryUrl, type RepositoryAdminDto } from '$lib/api/fetch-client';
  import BooleanBadge from '$lib/components/BooleanBadge.svelte';
  import CopyButton from '$lib/components/CopyButton.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { formatBytes, formatDateTime, formatRelative } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import { Button, Card, CardBody, CardHeader, CardTitle, Link, modalManager, toastManager } from '@immich/ui';
  import { mdiDeleteOutline, mdiKeyOutline, mdiPencilOutline } from '@mdi/js';
  import { HttpError } from '@oazapfts/runtime';
  import BackupStatusBadge from '../BackupStatusBadge.svelte';
  import type { PageProps } from './$types';
  import RepositoryEditModal from './RepositoryEditModal.svelte';
  import RepositoryUrlModal from './RepositoryUrlModal.svelte';

  const { params }: PageProps = $props();

  let repository = $state<RepositoryAdminDto | null>(null);
  let notFound = $state(false);
  let failed = $state(false);
  let busy = $state(false);

  const load = async (id: string) => {
    repository = null;
    notFound = false;
    failed = false;
    try {
      const result = await getRepository(id);
      if (id === params.id) {
        repository = result.repository;
      }
    } catch (error) {
      if (id !== params.id) {
        return;
      }
      if (error instanceof HttpError && error.status === 404) {
        notFound = true;
      } else {
        failed = true;
        handleError(error, 'Failed to load the repository');
      }
    }
  };

  $effect(() => {
    void load(params.id);
  });

  const formatDuration = (ms: number | null) => {
    if (ms === null) {
      return '—';
    }
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) {
      return `${seconds}s`;
    }
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) {
      return `${minutes}m ${seconds % 60}s`;
    }
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  };

  const edit = async (current: RepositoryAdminDto) => {
    const updated = await modalManager.show(RepositoryEditModal, {
      repository: current,
    });
    if (updated) {
      repository = updated;
      toastManager.success('Repository updated');
    }
  };

  const mintUrl = async (current: RepositoryAdminDto) => {
    busy = true;
    try {
      const { url } = await repositoryUrl(current.id);
      await modalManager.show(RepositoryUrlModal, { url, worm: current.worm });
    } catch (error) {
      if (error instanceof HttpError && error.status === 501) {
        toastManager.warning('Minting restic URLs is not configured on this deployment (RESTIC_JWT_PRIVATE_KEY).');
      } else {
        handleError(error, 'Failed to mint a restic URL');
      }
    } finally {
      busy = false;
    }
  };

  const remove = async (current: RepositoryAdminDto) => {
    const confirmed = await modalManager.showDialog({
      title: 'Delete repository',
      prompt: `Permanently delete ${current.name} owned by ${current.user.email}? Its backups are lost and this cannot be undone.`,
      confirmText: 'Delete',
      confirmColor: 'danger',
    });
    if (!confirmed) {
      return;
    }
    busy = true;
    try {
      await deleteRepository(current.id);
      toastManager.success('Repository deleted');
      await goto('/repositories');
    } catch (error) {
      handleError(error, 'Failed to delete the repository');
    } finally {
      busy = false;
    }
  };
</script>

{#if repository}
  {@const current = repository}
  {@const metrics = current.metrics}
  <PageHeader title={current.name} back={{ href: '/repositories', label: 'Repositories' }}>
    {#snippet actions()}
      <Button leadingIcon={mdiPencilOutline} variant="outline" disabled={busy} onclick={() => edit(current)}
        >Edit</Button
      >
      <Button leadingIcon={mdiKeyOutline} variant="outline" disabled={busy} onclick={() => mintUrl(current)}
        >Mint restic URL</Button
      >
      <Button leadingIcon={mdiDeleteOutline} color="danger" disabled={busy} onclick={() => remove(current)}
        >Delete</Button
      >
    {/snippet}
  </PageHeader>

  <div class="grid gap-6 lg:grid-cols-2">
    <Card>
      <CardHeader><CardTitle tag="h2">Details</CardTitle></CardHeader>
      <CardBody>
        <dl class="grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-4 gap-y-2 text-sm">
          <dt class="text-gray-500 dark:text-gray-400">ID</dt>
          <dd class="flex min-w-0 items-center gap-1">
            <span class="font-mono break-all">{current.id}</span>
            <CopyButton value={current.id} label="Copy repository ID" />
          </dd>
          <dt class="text-gray-500 dark:text-gray-400">Owner</dt>
          <dd class="break-all">
            <Link href="/users/{current.user.id}">{current.user.email}</Link>
            {#if current.user.disabled}
              <span class="text-gray-500 dark:text-gray-400">(disabled)</span>
            {/if}
          </dd>
          <dt class="text-gray-500 dark:text-gray-400">Connection</dt>
          <dd class="flex min-w-0 items-center gap-1">
            <span>{current.connectionType}</span>
            <span class="font-mono break-all text-gray-500 dark:text-gray-400">{current.connectionId}</span>
            <CopyButton value={current.connectionId} label="Copy connection ID" />
          </dd>
          <dt class="text-gray-500 dark:text-gray-400">Site</dt>
          <dd class="font-mono">{current.siteCode}</dd>
          <dt class="text-gray-500 dark:text-gray-400">Storage cluster</dt>
          <dd class="font-mono">{current.storageClusterCode}</dd>
          <dt class="text-gray-500 dark:text-gray-400">WORM</dt>
          <dd><BooleanBadge value={current.worm} yes="WORM" no="No" /></dd>
        </dl>
      </CardBody>
    </Card>

    <Card>
      <CardHeader><CardTitle tag="h2">Backups</CardTitle></CardHeader>
      <CardBody>
        <dl class="grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-4 gap-y-2 text-sm">
          <dt class="text-gray-500 dark:text-gray-400">Size</dt>
          <dd>{formatBytes(metrics.sizeBytes)}</dd>
          <dt class="text-gray-500 dark:text-gray-400">Last status</dt>
          <dd><BackupStatusBadge status={metrics.lastBackupStatus} /></dd>
          <dt class="text-gray-500 dark:text-gray-400">Last started</dt>
          <dd title={formatDateTime(metrics.lastStarted)}>
            {formatRelative(metrics.lastStarted)}
          </dd>
          <dt class="text-gray-500 dark:text-gray-400">Last backup</dt>
          <dd title={formatDateTime(metrics.lastBackup)}>
            {formatRelative(metrics.lastBackup)}
          </dd>
          <dt class="text-gray-500 dark:text-gray-400">Duration</dt>
          <dd>{formatDuration(metrics.lastBackupDuration)}</dd>
        </dl>
      </CardBody>
    </Card>
  </div>
{:else if notFound}
  <PageHeader title="Repository not found" back={{ href: '/repositories', label: 'Repositories' }} />
  <EmptyState message="No repository exists with ID {params.id}. It may have been deleted." />
{:else}
  <PageHeader title="Repository" back={{ href: '/repositories', label: 'Repositories' }} />
  <EmptyState loading={!failed} message="The repository could not be loaded." />
{/if}
