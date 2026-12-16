<script lang="ts">
  import { getInviteCode, type InviteCodeGetResponseDto } from '$lib/api/fetch-client';
  import CopyButton from '$lib/components/CopyButton.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import InviteStatusBadge from '$lib/components/InviteStatusBadge.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { formatDateTime, formatNumber, formatRelative } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import {
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    Link,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeading,
    TableRow,
    Text,
  } from '@immich/ui';
  import { mdiCancel } from '@mdi/js';
  import { HttpError } from '@oazapfts/runtime';
  import { confirmRevokeInviteCode } from '../revoke';
  import type { PageProps } from './$types';

  const { params }: PageProps = $props();

  let detail = $state<InviteCodeGetResponseDto | null>(null);
  let notFound = $state(false);
  let failed = $state(false);
  let busy = $state(false);

  const load = async (id: string) => {
    detail = null;
    notFound = false;
    failed = false;
    try {
      const result = await getInviteCode(id);
      if (id === params.id) {
        detail = result;
      }
    } catch (error) {
      if (id !== params.id) {
        return;
      }
      if (error instanceof HttpError && (error.status === 404 || error.status === 400)) {
        notFound = true;
      } else {
        failed = true;
        handleError(error, 'Failed to load the invite code');
      }
    }
  };

  $effect(() => {
    void load(params.id);
  });

  const revoke = async (current: InviteCodeGetResponseDto) => {
    busy = true;
    try {
      const revoked = await confirmRevokeInviteCode(current.inviteCode);
      if (revoked) {
        current.inviteCode = revoked;
      }
    } finally {
      busy = false;
    }
  };
</script>

{#if detail}
  {@const current = detail}
  {@const inviteCode = current.inviteCode}
  <PageHeader title={inviteCode.name} back={{ href: '/invite-codes', label: 'Invite codes' }}>
    {#snippet actions()}
      {#if !inviteCode.revokedAt}
        <Button leadingIcon={mdiCancel} color="danger" disabled={busy} onclick={() => revoke(current)}>Revoke</Button>
      {/if}
    {/snippet}
  </PageHeader>

  <div class="grid gap-6 lg:grid-cols-2">
    <Card>
      <CardHeader><CardTitle tag="h2">Details</CardTitle></CardHeader>
      <CardBody>
        <dl class="grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-4 gap-y-2 text-sm">
          <dt class="text-gray-500 dark:text-gray-400">Code</dt>
          <dd class="flex min-w-0 items-center gap-1">
            <span class="font-mono break-all">{inviteCode.code}</span>
            <CopyButton value={inviteCode.code} label="Copy code" />
          </dd>
          <dt class="text-gray-500 dark:text-gray-400">Invite link</dt>
          <dd class="flex min-w-0 items-center gap-1">
            <span class="break-all">{inviteCode.inviteUrl}</span>
            <CopyButton value={inviteCode.inviteUrl} label="Copy invite link" />
          </dd>
          <dt class="text-gray-500 dark:text-gray-400">Status</dt>
          <dd><InviteStatusBadge invite={inviteCode} /></dd>
          <dt class="text-gray-500 dark:text-gray-400">Uses</dt>
          <dd>
            {formatNumber(inviteCode.uses)} / {inviteCode.maxUses === null
              ? 'unlimited'
              : formatNumber(inviteCode.maxUses)}
          </dd>
          <dt class="text-gray-500 dark:text-gray-400">Expires</dt>
          <dd title={formatRelative(inviteCode.expiresAt)}>
            {inviteCode.expiresAt ? formatDateTime(inviteCode.expiresAt) : 'Never'}
          </dd>
          {#if inviteCode.revokedAt}
            <dt class="text-gray-500 dark:text-gray-400">Revoked</dt>
            <dd title={formatRelative(inviteCode.revokedAt)}>
              {formatDateTime(inviteCode.revokedAt)}
            </dd>
          {/if}
          <dt class="text-gray-500 dark:text-gray-400">Created</dt>
          <dd title={formatRelative(inviteCode.createdAt)}>
            {formatDateTime(inviteCode.createdAt)}
          </dd>
        </dl>
      </CardBody>
    </Card>

    <Card>
      <CardHeader><CardTitle tag="h2">Redemptions</CardTitle></CardHeader>
      <CardBody>
        {#if current.redemptions.length === 0}
          <Text color="muted">Nobody has signed up with this code yet.</Text>
        {:else}
          <div class="overflow-x-auto">
            <Table striped spacing="small">
              <TableHeader>
                <TableHeading>User</TableHeading>
                <TableHeading>Redeemed</TableHeading>
              </TableHeader>
              <TableBody>
                {#each current.redemptions as redemption, index (index)}
                  <TableRow>
                    <TableCell class="break-all">
                      {#if redemption.userId}
                        <Link href="/users/{redemption.userId}">{redemption.email ?? redemption.userId}</Link>
                      {:else}
                        <Text color="muted" inline>Deleted account</Text>
                      {/if}
                    </TableCell>
                    <TableCell title={formatDateTime(redemption.createdAt)}>
                      {formatRelative(redemption.createdAt)}
                    </TableCell>
                  </TableRow>
                {/each}
              </TableBody>
            </Table>
          </div>
        {/if}
      </CardBody>
    </Card>
  </div>
{:else if notFound}
  <PageHeader title="Invite code not found" back={{ href: '/invite-codes', label: 'Invite codes' }} />
  <EmptyState message="No invite code exists with ID {params.id}." />
{:else}
  <PageHeader title="Invite code" back={{ href: '/invite-codes', label: 'Invite codes' }} />
  <EmptyState
    loading={!failed}
    {failed}
    onRetry={() => load(params.id)}
    message="The invite code could not be loaded."
  />
{/if}
