<script lang="ts">
  import { listUserSupportLogSessions, type SupportLogSessionAdminDto } from '$lib/api/fetch-client';
  import BooleanBadge from '$lib/components/BooleanBadge.svelte';
  import CopyButton from '$lib/components/CopyButton.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import { formatBytes, formatDateTime, formatNumber, formatRelative } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import { Badge, Table, TableBody, TableCell, TableHeader, TableHeading, TableRow } from '@immich/ui';
  import { onMount } from 'svelte';
  import UserSection from './UserSection.svelte';

  type Props = { userId: string; class?: string };

  const { userId, class: className }: Props = $props();

  let sessions = $state<SupportLogSessionAdminDto[] | null>(null);

  let failed = $state(false);

  const load = async () => {
    failed = false;
    try {
      sessions = (await listUserSupportLogSessions(userId)).sessions;
    } catch (error) {
      failed = true;
      handleError(error, 'Failed to load support log sessions');
    }
  };

  onMount(load);
</script>

<UserSection title="Support log sessions" class={className}>
  {#if !sessions || sessions.length === 0}
    <EmptyState loading={!sessions && !failed} {failed} onRetry={load} message="No support log sessions." />
  {:else}
    <div class="overflow-x-auto">
      <Table striped spacing="small">
        <TableHeader>
          <TableHeading>Support code</TableHeading>
          <TableHeading>Job</TableHeading>
          <TableHeading>Client</TableHeading>
          <TableHeading>Lines</TableHeading>
          <TableHeading>Size</TableHeading>
          <TableHeading>Paths</TableHeading>
          <TableHeading>Started</TableHeading>
          <TableHeading>Last batch</TableHeading>
          <TableHeading>Finished</TableHeading>
        </TableHeader>
        <TableBody>
          {#each sessions as session (session.id)}
            <TableRow>
              <TableCell>
                <span class="font-mono break-all">{session.id}</span>
                <CopyButton value="support_session:{session.id}" label="Copy VictoriaLogs query" />
              </TableCell>
              <TableCell class="break-all" title={session.jobId}>{session.jobName}</TableCell>
              <TableCell class="font-mono">{session.clientVersion ?? '—'}</TableCell>
              <TableCell>
                <div class="flex flex-wrap items-center gap-2">
                  <span title="{formatNumber(session.batchCount)} batches">{formatNumber(session.lineCount)}</span>
                  {#if session.droppedLineCount > 0}
                    <Badge size="small" color="warning">{formatNumber(session.droppedLineCount)} dropped</Badge>
                  {/if}
                </div>
              </TableCell>
              <TableCell>{formatBytes(session.byteCount)}</TableCell>
              <TableCell><BooleanBadge value={session.includesPaths} /></TableCell>
              <TableCell title={formatDateTime(session.createdAt)}>{formatRelative(session.createdAt)}</TableCell>
              <TableCell title={formatDateTime(session.lastBatchAt)}>{formatRelative(session.lastBatchAt)}</TableCell>
              <TableCell title={formatDateTime(session.finishedAt)}>
                {#if session.finishedAt}
                  {formatRelative(session.finishedAt)}
                {:else}
                  <Badge size="small" color="info">Open</Badge>
                {/if}
              </TableCell>
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </div>
  {/if}
</UserSection>
