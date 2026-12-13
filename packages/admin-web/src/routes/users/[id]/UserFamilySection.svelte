<script lang="ts">
  import { getUserFamily, deleteUserFamilyRejoinWait, type FamilyAdminDto } from '$lib/api/fetch-client';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import { formatDateTime, formatRelative } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import { Badge, Button, Link, Table, TableBody, TableCell, TableHeader, TableHeading, TableRow } from '@immich/ui';
  import { onMount } from 'svelte';
  import UserSection from './UserSection.svelte';

  type Props = { userId: string };

  const { userId }: Props = $props();

  let family = $state<FamilyAdminDto | null>(null);
  let loaded = $state(false);
  let failed = $state(false);
  let rejoinAvailableAt = $state<string | null>(null);
  let reason = $state('');
  let busy = $state(false);

  const load = async () => {
    failed = false;
    try {
      const result = await getUserFamily(userId);
      family = result.family;
      rejoinAvailableAt = result.rejoinAvailableAt;
      loaded = true;
    } catch (error) {
      failed = true;
      handleError(error, 'Failed to load the family');
    }
  };

  const liftWait = async (event: SubmitEvent) => {
    event.preventDefault();

    if (busy) {
      return;
    }

    busy = true;
    try {
      await deleteUserFamilyRejoinWait(userId, { reason });
      reason = '';
      await load();
    } catch (error) {
      handleError(error, 'Failed to lift the family rejoin wait');
    } finally {
      busy = false;
    }
  };

  onMount(load);
</script>

<UserSection title="Family">
  {#if !family || (family.members.length < 2 && family.invites.length === 0)}
    <EmptyState
      loading={!loaded && !failed}
      {failed}
      onRetry={load}
      message={family
        ? 'Pays for their own storage only.'
        : 'No billing account; one is created when they next sign in.'}
    />
  {:else}
    <div class="overflow-x-auto">
      <Table striped spacing="small">
        <TableHeader>
          <TableHeading>Member</TableHeading>
          <TableHeading>Role</TableHeading>
          <TableHeading>Joined</TableHeading>
        </TableHeader>
        <TableBody>
          {#each family.members as member (member.userId)}
            <TableRow>
              <TableCell class="break-all" title={member.userId}>
                {#if member.userId === userId}
                  {member.email}
                {:else}
                  <Link href="/users/{member.userId}">{member.email}</Link>
                {/if}
              </TableCell>
              <TableCell>
                <Badge size="small" color={member.isOwner ? 'primary' : 'info'}>
                  {member.isOwner ? 'Owner (pays)' : 'Member'}
                </Badge>
              </TableCell>
              <TableCell title={formatDateTime(member.joinedAt)}>{formatRelative(member.joinedAt)}</TableCell>
            </TableRow>
          {/each}
          {#each family.invites as invite (invite.id)}
            <TableRow>
              <TableCell class="break-all">{invite.email}</TableCell>
              <TableCell><Badge size="small" color="warning">Invited</Badge></TableCell>
              <TableCell title={formatDateTime(invite.expiresAt)}>expires {formatRelative(invite.expiresAt)}</TableCell>
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </div>
  {/if}
  {#if rejoinAvailableAt}
    <details class="mt-3">
      <summary class="cursor-pointer">Can join a family after {formatDateTime(rejoinAvailableAt)}</summary>
      <form class="mt-2 grid gap-2" onsubmit={liftWait}>
        <label for="family-wait-reason">Reason</label>
        <textarea id="family-wait-reason" class="rounded border px-2 py-1" bind:value={reason} maxlength="500" required
        ></textarea>
        <div><Button type="submit" loading={busy}>Lift family rejoin wait</Button></div>
      </form>
    </details>
  {/if}
</UserSection>
