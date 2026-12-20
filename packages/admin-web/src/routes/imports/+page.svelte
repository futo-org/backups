<script lang="ts">
  import { page } from '$app/state';
  import { getImportQueue, type ImportQueueDto, type ImportControlDto } from '$lib/api/fetch-client';
  import { formatBytes, formatDateTime, formatRelative } from '$lib/utils/format';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import CopyButton from '$lib/components/CopyButton.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import { Button, Badge, Link, modalManager, toastManager, type Color } from '@immich/ui';
  import { mdiRefresh, mdiPause, mdiPlay, mdiAlertOctagonOutline } from '@mdi/js';
  import { untrack } from 'svelte';
  import UserSection from '../users/[id]/UserSection.svelte';
  import UserImportLimit from './UserImportLimit.svelte';
  import ControlModal from './ControlModal.svelte';

  type Job = ImportQueueDto['jobs'][number];
  type State = Job['state'];
  type Action = ImportControlDto['action'] | 'drain' | 'open' | 'stop' | 'clear';
  const activityLabels: Record<string, string> = {
    open: 'Queue reopened',
    drain: 'Queue paused',
    stop: 'Emergency stop activated',
    clear: 'Emergency stop cleared',
  };
  const states: Record<State, string> = {
    queued: 'Queued',
    preparing: 'Preparing',
    copying: 'Copying',
    verifying: 'Verifying',
    paused: 'Staff pause',
    billing: 'Billing required',
    access: 'Access required',
    cleanup: 'Cleaning up',
    failed: 'Failed',
    ready: 'Copied',
    cancelled: 'Cancelled',
  };
  const colors: Partial<Record<State, Color>> = {
    failed: 'danger',
    copying: 'info',
    ready: 'success',
    access: 'warning',
    billing: 'warning',
    paused: 'warning',
  };
  const userId = $derived(page.url.searchParams.get('userId') ?? undefined);
  let filter = $state<State | ''>('');
  $effect(() => {
    void userId;
    filter = '';
    offset = 0;
  });
  let offset = $state(0);
  let data = $state<ImportQueueDto>();
  let failed = $state(false);
  let now = $state(Date.now());
  let version = 0;
  let pending = $state(false);
  async function refresh(
    query: Parameters<typeof getImportQueue>[0] = { userId, state: filter || undefined, offset },
    invalidate = false,
  ) {
    if (pending && !invalidate) return;
    pending = true;
    const id = ++version;
    try {
      const result = await getImportQueue(query);
      if (id !== version) return;
      data = result;
      failed = false;
      now = Date.now();
    } catch {
      if (id === version) {
        failed = true;
      }
    } finally {
      if (id === version) pending = false;
    }
  }
  $effect(() => {
    const query = { userId, state: filter || undefined, offset };
    untrack(() => {
      data = undefined;
      failed = false;
      void refresh(query, true);
    });
    const timer = setInterval(() => {
      if (!document.hidden) void refresh(query);
    }, 10000);
    return () => {
      clearInterval(timer);
      version++;
    };
  });
  async function control(action: Action, job?: Job) {
    if (await modalManager.show(ControlModal, { action, job, stopId: data?.emergencyStopId })) {
      toastManager.success('Import controls updated');
      await refresh(undefined, true);
    }
  }
  const fresh = (stamp: string | null, seconds: number) => Boolean(stamp && now - Date.parse(stamp) < seconds * 1000);
  const count = (...keys: State[]) => keys.reduce((sum, key) => sum + (data?.counts[key] ?? 0), 0);
  const summaries = $derived([
    ['Copying', count('copying')],
    ['Queued', count('queued')],
    ['Scanning', data?.scanning ?? 0],
    ['Needs attention', count('billing', 'access', 'paused', 'failed')],
  ]);
</script>

<svelte:head><title>Imports · FUTO Backups Admin</title></svelte:head>
<PageHeader
  title="Imports"
  description={userId
    ? 'Transfers for the selected payer. Queue controls affect all payers.'
    : 'Monitor restic transfers from Backblaze B2 and Amazon S3.'}
>
  {#snippet actions()}
    {#if userId}<Button variant="outline" href="/imports">All payers</Button>{/if}
    <Button variant="outline" leadingIcon={mdiRefresh} disabled={pending} onclick={() => refresh()}>Refresh</Button>
    {#if !userId}
      {#if data?.emergencyStopId}
        <Button variant="outline" disabled={failed} onclick={() => control('clear')}>Clear emergency stop</Button>
      {:else}
        {#if data}<Button
            variant="outline"
            leadingIcon={data.paused ? mdiPlay : mdiPause}
            disabled={failed}
            onclick={() => control(data?.paused ? 'open' : 'drain')}
            >{data.paused ? 'Reopen queue' : 'Pause queue'}</Button
          >{/if}
        <Button color="danger" variant="outline" leadingIcon={mdiAlertOctagonOutline} onclick={() => control('stop')}
          >Emergency stop</Button
        >
      {/if}{/if}
  {/snippet}
</PageHeader>
{#if data}
  <div class="flex flex-col gap-5">
    {#if data.emergencyStopId}
      <div role="alert" class="rounded-xl border border-red-500/40 bg-red-500/5 px-5 py-4 text-sm">
        <strong class="mb-1 block text-base">Emergency stop active</strong>
        All transfer leases are revoked. Scans, transfers and cleanup are on hold. Expiry still applies. Clear the stop to
        restore cleanup, then reopen the queue when it is safe to copy again.
      </div>
    {:else if data.recovering}
      <div role="alert" class="rounded-xl border border-amber-500/40 bg-amber-500/5 px-5 py-4 text-sm">
        <strong class="mb-1 block text-base">Emergency stop cleared · queue still paused</strong>
        Cleanup can run. The critical alert stays active until staff reopen the queue.
      </div>
    {/if}
    {#if failed}<p role="alert">
        Refresh failed. Showing the last successful response. Refresh before resuming work.
      </p>{/if}
    <div class="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
      {#if data.emergencyStopId}<Badge color="danger">Stopped</Badge>
      {:else if !fresh(data.workerSeenAt, 90)}<Badge color="warning">No recent worker heartbeat</Badge>
      {:else if data.paused || data.workerDrain}<Badge color="warning">Queue paused</Badge>
      {:else}<Badge color="success">Queue running</Badge>{/if}
      {#if data.workerDrain}<span>Paused by deployment</span>{/if}
      <span>{data.cluster ?? 'Worker'} · {formatRelative(data.workerSeenAt, now)}</span>
      {#each data.nodes as agent (agent.node)}
        <span class="inline-flex items-center gap-2" title={formatDateTime(agent.seenAt)}
          ><span class:live={fresh(agent.seenAt, 300)} class="dot"></span>{agent.node} · {fresh(agent.seenAt, 300)
            ? 'online'
            : 'offline'}</span
        >
      {:else}<span>No agents reporting</span>{/each}
      <span class="ml-auto text-muted">Refreshes every 10 seconds</span>
    </div>
    {#if userId}{#key userId}<UserImportLimit {userId} inline changed={refresh} />{/key}{/if}
    <div class="summary grid grid-cols-2 gap-y-4 sm:grid-cols-4">
      {#each summaries as [label, value]}<div>
          <div class="text-sm text-muted">{label}</div>
          <strong class="text-3xl font-medium tabular-nums">{value}</strong>
        </div>{/each}
    </div>
    <UserSection title="Transfer queue">
      {#snippet actions()}
        <select
          aria-label="Filter by state"
          bind:value={filter}
          onchange={() => (offset = 0)}
          class="rounded-lg border border-current/20 px-3 py-2 text-sm"
        >
          <option value="">All states</option>
          {#each Object.entries(states) as [key, label]}<option value={key}>{label} ({data?.counts[key] ?? 0})</option
            >{/each}
        </select>
      {/snippet}
      <div class="overflow-x-auto">
        <table class="w-full text-left text-sm">
          <thead
            ><tr
              ><th>Account and job</th><th>State</th><th>Verified data</th><th>Agent</th><th>Last update</th><th
                class="text-right">Controls</th
              ></tr
            ></thead
          >
          <tbody
            >{#each data.jobs as job (job.id)}
              <tr>
                <td
                  ><Link href={'/imports?userId=' + job.userId}>{job.email}</Link>
                  <div class="flex items-center gap-1 text-xs text-muted">
                    {job.provider === 'aws' ? 'Amazon S3' : 'Backblaze B2'} ·
                    <span title={job.id}>{job.id.slice(0, 8)}</span><CopyButton value={job.id} label="Copy job ID" />
                  </div></td
                >
                <td
                  ><Badge color={colors[job.state] ?? 'secondary'} size="small">{states[job.state]}</Badge
                  >{#if job.reason && job.reason !== job.state}<div class="mt-1 text-xs text-muted">
                      {job.reason}
                    </div>{/if}</td
                >
                <td
                  ><div class="whitespace-nowrap tabular-nums">
                    {formatBytes(job.transferred, 'decimal')} / {formatBytes(job.bytes, 'decimal')}
                  </div>
                  <progress aria-label="Verified bytes" value={job.transferred} max={job.bytes || 1}></progress></td
                >
                <td>{job.node ?? '—'}</td>
                <td
                  ><div title={formatDateTime(job.updatedAt)}>{formatRelative(job.updatedAt, now)}</div>
                  <div class="text-xs text-muted">
                    {#if job.state === 'copying' || job.state === 'cleanup'}Progress {formatRelative(
                        job.progressAt,
                        now,
                      )}{:else if job.attempts}{job.attempts}
                      {job.attempts === 1
                        ? 'attempt'
                        : 'attempts'}{:else if !['ready', 'failed', 'cancelled'].includes(job.state)}Expires
                      {formatRelative(job.expiresAt, now)}{/if}
                  </div></td
                >
                <td
                  ><div class="flex justify-end gap-1">
                    {#if job.state === 'paused'}<Button
                        variant="outline"
                        size="small"
                        disabled={failed || !!data.emergencyStopId}
                        onclick={() => control('resume', job)}>Resume</Button
                      >
                    {:else if ['queued', 'copying', 'preparing', 'verifying'].includes(job.state)}<Button
                        variant="outline"
                        size="small"
                        disabled={failed}
                        onclick={() => control('pause', job)}>Pause</Button
                      >{/if}
                    {#if !['ready', 'cancelled', 'failed', 'cleanup'].includes(job.state)}<Button
                        variant="ghost"
                        size="small"
                        color="danger"
                        disabled={failed}
                        onclick={() => control('cancel', job)}>Cancel</Button
                      >
                    {:else}<Link href={'/users/' + job.userId}>Account</Link>{/if}
                  </div></td
                >
              </tr>
            {:else}<tr><td colspan="6" class="text-center text-muted">No transfers match this view.</td></tr
              >{/each}</tbody
          >
        </table>
      </div>
      {#if offset || data.hasMore}<div class="mt-4 flex justify-end gap-3">
          <Button size="small" variant="outline" disabled={!offset} onclick={() => (offset -= 50)}>Previous</Button
          ><Button size="small" variant="outline" disabled={!data.hasMore} onclick={() => (offset += 50)}>Next</Button>
        </div>{/if}
    </UserSection>
    <UserSection title="Recent staff activity">
      {#each data.actions as action}<div class="activity flex flex-wrap gap-x-4 gap-y-1 py-3 text-sm">
          <span class="text-muted">{formatDateTime(action.at)}</span><strong>{action.staffSub}</strong>
          <span
            >{action.action === 'limit'
              ? 'Limit set to ' + action.limitTB + ' TB'
              : (activityLabels[action.action] ?? action.action + ' · ' + action.jobId?.slice(0, 8))}</span
          >
          {#if action.userId}<Link href={'/users/' + action.userId}>Account</Link>{/if}
          <span class="break-all text-muted">{action.reason}</span>
        </div>{:else}<p class="text-sm text-muted">No staff changes recorded.</p>{/each}
    </UserSection>
  </div>
{:else}<EmptyState loading={!failed} {failed} onRetry={() => refresh()} message="Could not load imports." />{/if}

<style>
  .summary {
    border: 1px solid color-mix(in srgb, currentColor 14%, transparent);
    border-radius: 14px;
    padding: 1.1rem 0;
  }
  .summary > div {
    padding: 0 1.3rem;
  }
  .summary > div + div {
    border-left: 1px solid color-mix(in srgb, currentColor 12%, transparent);
  }
  .dot {
    width: 8px;
    height: 8px;
    background: #c97c24;
    border-radius: 100%;
  }
  .dot.live {
    background: #259968;
  }
  th,
  td {
    padding: 0.75rem 0.5rem;
    vertical-align: middle;
  }
  th {
    font-weight: 550;
    white-space: nowrap;
    color: color-mix(in srgb, currentColor 70%, transparent);
  }
  tr,
  .activity + .activity {
    border-top: 1px solid color-mix(in srgb, currentColor 10%, transparent);
  }
  thead tr {
    border-top: 0;
  }
  progress {
    display: block;
    margin-top: 6px;
    accent-color: var(--immich-ui-primary-500);
    width: 100%;
    height: 0.4rem;
  }
</style>
