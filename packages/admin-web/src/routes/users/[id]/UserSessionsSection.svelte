<script lang="ts">
  import { deleteSession, deleteUserSessions, listUserSessions, type SessionDto } from '$lib/api/fetch-client';
  import CopyButton from '$lib/components/CopyButton.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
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
  import { mdiLogout } from '@mdi/js';
  import { onMount } from 'svelte';
  import UserSection from './UserSection.svelte';

  type Props = { userId: string };

  const { userId }: Props = $props();

  let sessions = $state<SessionDto[] | null>(null);

  let failed = $state(false);

  const load = async () => {
    failed = false;
    try {
      sessions = (await listUserSessions(userId)).items;
    } catch (error) {
      failed = true;
      handleError(error, 'Failed to load sessions');
    }
  };

  onMount(load);

  const revoke = async (session: SessionDto) => {
    const confirmed = await modalManager.showDialog({
      title: 'Revoke session',
      prompt: 'Revoke this session? The device using it is signed out.',
      confirmText: 'Revoke',
      confirmColor: 'danger',
    });
    if (!confirmed) {
      return;
    }
    try {
      await deleteSession(session.id);
      sessions = sessions?.filter((item) => item.id !== session.id) ?? null;
      toastManager.success('Session revoked');
    } catch (error) {
      handleError(error, 'Failed to revoke the session');
    }
  };

  const revokeAll = async () => {
    const confirmed = await modalManager.showDialog({
      title: 'Revoke all sessions',
      prompt: 'Revoke every session for this user? They are signed out everywhere.',
      confirmText: 'Revoke all',
      confirmColor: 'danger',
    });
    if (!confirmed) {
      return;
    }
    try {
      await deleteUserSessions(userId);
      sessions = [];
      toastManager.success('All sessions revoked');
    } catch (error) {
      handleError(error, 'Failed to revoke the sessions');
    }
  };
</script>

<UserSection title="Sessions">
  {#snippet actions()}
    {#if sessions && sessions.length > 0}
      <Button size="small" variant="outline" color="danger" leadingIcon={mdiLogout} onclick={revokeAll}
        >Revoke all</Button
      >
    {/if}
  {/snippet}
  {#if !sessions || sessions.length === 0}
    <EmptyState loading={!sessions && !failed} {failed} onRetry={load} message="No active sessions." />
  {:else}
    <div class="overflow-x-auto">
      <Table striped spacing="small">
        <TableHeader>
          <TableHeading>Session ID</TableHeading>
          <TableHeading class="w-12"><span class="sr-only">Actions</span></TableHeading>
        </TableHeader>
        <TableBody>
          {#each sessions as session (session.id)}
            <TableRow>
              <TableCell>
                <span class="font-mono break-all">{session.id}</span>
                <CopyButton value={session.id} label="Copy session ID" />
              </TableCell>
              <TableCell>
                <IconButton
                  icon={mdiLogout}
                  aria-label="Revoke session {session.id}"
                  variant="ghost"
                  color="danger"
                  size="small"
                  onclick={() => revoke(session)}
                />
              </TableCell>
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </div>
  {/if}
</UserSection>
