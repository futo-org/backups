<script lang="ts">
  import { getUserFamily, type FamilyAdminDto } from '$lib/api/fetch-client';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import { formatDateTime, formatRelative } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import { Badge, Link, Table, TableBody, TableCell, TableHeader, TableHeading, TableRow } from '@immich/ui';
  import { onMount } from 'svelte';
  import UserSection from './UserSection.svelte';

  type Props = { userId: string };

  const { userId }: Props = $props();

  let family = $state<FamilyAdminDto | null>(null);
  let loaded = $state(false);
  let failed = $state(false);

  const load = async () => {
    failed = false;
    try {
      family = (await getUserFamily(userId)).family;
      loaded = true;
    } catch (error) {
      failed = true;
      handleError(error, 'Failed to load the family');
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
</UserSection>
