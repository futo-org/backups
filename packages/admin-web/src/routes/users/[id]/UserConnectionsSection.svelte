<script lang="ts">
  import { listUserConnections, type ConnectionAdminDto } from '$lib/api/fetch-client';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import { formatDateTime, formatRelative } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import { Badge, Table, TableBody, TableCell, TableHeader, TableHeading, TableRow } from '@immich/ui';
  import { onMount } from 'svelte';
  import UserSection from './UserSection.svelte';

  type Props = { userId: string };

  const { userId }: Props = $props();

  let connections = $state<ConnectionAdminDto[] | null>(null);

  let failed = $state(false);

  const load = async () => {
    failed = false;
    try {
      connections = (await listUserConnections(userId)).connections;
    } catch (error) {
      failed = true;
      handleError(error, 'Failed to load connections');
    }
  };

  onMount(load);
</script>

<UserSection title="Connections">
  {#if !connections || connections.length === 0}
    <EmptyState loading={!connections && !failed} {failed} onRetry={load} message="No connections." />
  {:else}
    <div class="overflow-x-auto">
      <Table striped spacing="small">
        <TableHeader>
          <TableHeading>Type</TableHeading>
          <TableHeading>Name</TableHeading>
          <TableHeading>Created</TableHeading>
          <TableHeading>Last seen</TableHeading>
        </TableHeader>
        <TableBody>
          {#each connections as connection (connection.id)}
            <TableRow>
              <TableCell><Badge size="small" color="info">{connection.type}</Badge></TableCell>
              <TableCell class="break-all" title={connection.id}>
                {connection.name}
                {#if connection.clientName !== connection.name}
                  <span class="text-gray-500 dark:text-gray-400">({connection.clientName})</span>
                {/if}
              </TableCell>
              <TableCell title={formatDateTime(connection.createdAt)}>{formatRelative(connection.createdAt)}</TableCell>
              <TableCell title={formatDateTime(connection.lastSeenAt)}
                >{formatRelative(connection.lastSeenAt)}</TableCell
              >
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </div>
  {/if}
</UserSection>
