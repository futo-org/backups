<script lang="ts">
  import { goto } from '$app/navigation';
  import { listInviteCodes, type InviteCodeDto } from '$lib/api/fetch-client';
  import CopyButton from '$lib/components/CopyButton.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import InviteStatusBadge from '$lib/components/InviteStatusBadge.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { formatDateTime, formatNumber, formatRelative } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import {
    Button,
    IconButton,
    Link,
    modalManager,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeading,
    TableRow,
    toastManager,
  } from '@immich/ui';
  import { mdiCancel, mdiPlus } from '@mdi/js';
  import { onMount } from 'svelte';
  import InviteCodeCreateModal from './InviteCodeCreateModal.svelte';
  import { confirmRevokeInviteCode } from './revoke';

  let inviteCodes = $state<InviteCodeDto[]>([]);
  let loaded = $state(false);
  let failed = $state(false);

  const load = async () => {
    failed = false;
    try {
      const { items } = await listInviteCodes();
      inviteCodes = items;
      loaded = true;
    } catch (error) {
      failed = !loaded;
      handleError(error, 'Failed to load invite codes');
    }
  };

  onMount(() => load());

  const create = async () => {
    const inviteCode = await modalManager.show(InviteCodeCreateModal);
    if (inviteCode) {
      toastManager.success(`Created ${inviteCode.code}`);
      await goto(`/invite-codes/${inviteCode.id}`);
    }
  };

  const revoke = async (inviteCode: InviteCodeDto) => {
    const revoked = await confirmRevokeInviteCode(inviteCode);
    if (revoked) {
      inviteCodes = inviteCodes.map((item) => (item.id === revoked.id ? revoked : item));
    }
  };
</script>

<PageHeader title="Invite codes" description="Shareable codes that let anyone holding them sign up.">
  {#snippet actions()}
    <Button leadingIcon={mdiPlus} onclick={create}>Create</Button>
  {/snippet}
</PageHeader>

{#if inviteCodes.length === 0}
  <EmptyState loading={!loaded && !failed} {failed} onRetry={load} message="No invite codes yet." />
{:else}
  <div class="overflow-x-auto">
    <Table striped spacing="small">
      <TableHeader>
        <TableHeading>Name</TableHeading>
        <TableHeading>Code</TableHeading>
        <TableHeading>Uses</TableHeading>
        <TableHeading>Expires</TableHeading>
        <TableHeading>Status</TableHeading>
        <TableHeading>Created</TableHeading>
        <TableHeading class="w-12"><span class="sr-only">Actions</span></TableHeading>
      </TableHeader>
      <TableBody>
        {#each inviteCodes as inviteCode (inviteCode.id)}
          <TableRow>
            <TableCell class="break-all">
              <Link href="/invite-codes/{inviteCode.id}">{inviteCode.name}</Link>
            </TableCell>
            <TableCell>
              <span class="font-mono">{inviteCode.code}</span>
              <CopyButton value={inviteCode.code} label="Copy code" />
              <CopyButton value={inviteCode.inviteUrl} label="Copy invite link" />
            </TableCell>
            <TableCell>
              {formatNumber(inviteCode.uses)} / {inviteCode.maxUses === null ? '∞' : formatNumber(inviteCode.maxUses)}
            </TableCell>
            <TableCell title={formatDateTime(inviteCode.expiresAt)}>
              {inviteCode.expiresAt ? formatRelative(inviteCode.expiresAt) : 'Never'}
            </TableCell>
            <TableCell title={formatDateTime(inviteCode.revokedAt)}>
              <InviteStatusBadge invite={inviteCode} />
            </TableCell>
            <TableCell title={formatDateTime(inviteCode.createdAt)}>{formatRelative(inviteCode.createdAt)}</TableCell>
            <TableCell>
              {#if !inviteCode.revokedAt}
                <IconButton
                  icon={mdiCancel}
                  aria-label="Revoke {inviteCode.name}"
                  variant="ghost"
                  color="danger"
                  size="small"
                  onclick={() => revoke(inviteCode)}
                />
              {/if}
            </TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  </div>
{/if}
