<script lang="ts">
  import {
    listBatches,
    listClaims,
    revokeClaim,
    type DiscordInviteBatchDto,
    type DiscordInviteClaimDto,
  } from '$lib/api/fetch-client';
  import BooleanBadge from '$lib/components/BooleanBadge.svelte';
  import CopyButton from '$lib/components/CopyButton.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { formatDateTime, formatNumber, formatRelative } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import {
    Badge,
    Button,
    Heading,
    IconButton,
    modalManager,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeading,
    TableRow,
    Text,
    toastManager,
  } from '@immich/ui';
  import { mdiAccountRemoveOutline } from '@mdi/js';
  import { onMount } from 'svelte';
  import DiscordBatchCancelModal from './DiscordBatchCancelModal.svelte';

  let batches = $state<DiscordInviteBatchDto[]>([]);
  let batchesLoaded = $state(false);
  let batchesFailed = $state(false);
  let claims = $state<DiscordInviteClaimDto[]>([]);
  let claimsLoaded = $state(false);
  let claimsFailed = $state(false);

  const loadBatches = async () => {
    batchesFailed = false;
    try {
      batches = (await listBatches()).items;
      batchesLoaded = true;
    } catch (error) {
      batchesFailed = !batchesLoaded;
      handleError(error, 'Failed to load invite batches');
    }
  };

  const loadClaims = async () => {
    claimsFailed = false;
    try {
      claims = (await listClaims()).items;
      claimsLoaded = true;
    } catch (error) {
      claimsFailed = !claimsLoaded;
      handleError(error, 'Failed to load invite claims');
    }
  };

  onMount(() => Promise.all([loadBatches(), loadClaims()]));

  const unused = (batch: DiscordInviteBatchDto) => Math.max(batch.claimed - batch.used, 0);

  const shortId = (id: string) => id.slice(0, 8);

  const cancel = async (batch: DiscordInviteBatchDto) => {
    const result = await modalManager.show(DiscordBatchCancelModal, { batch });
    if (!result) {
      return;
    }
    toastManager.success(
      result.revokedClaims > 0
        ? `Batch cancelled, ${formatNumber(result.revokedClaims)} unused claim${result.revokedClaims === 1 ? '' : 's'} revoked`
        : 'Batch cancelled',
    );
    await Promise.all([loadBatches(), loadClaims()]);
  };

  const revoke = async (claim: DiscordInviteClaimDto) => {
    const who = claim.discordUsername ?? claim.discordUserId;
    const confirmed = await modalManager.showDialog({
      title: 'Revoke claim',
      prompt: `Revoke the invite ${who} claimed? Their invite stops working. Claims that were already redeemed, or whose Discord account is linked, cannot be revoked; manage the user account instead.`,
      confirmText: 'Revoke',
      confirmColor: 'danger',
    });
    if (!confirmed) {
      return;
    }
    try {
      await revokeClaim(claim.discordUserId);
      claims = claims.filter((item) => item.id !== claim.id);
      toastManager.success('Claim revoked');
      await loadBatches();
    } catch (error) {
      handleError(error, 'Failed to revoke the claim');
    }
  };
</script>

<PageHeader
  title="Discord invites"
  description="Invite drops posted by the Discord bot, and the invites people claimed from them."
/>

<section class="mb-10">
  <Heading size="small" tag="h2" class="mb-3">Batches</Heading>
  {#if batches.length === 0}
    <EmptyState
      loading={!batchesLoaded && !batchesFailed}
      failed={batchesFailed}
      onRetry={loadBatches}
      message="No invite batches yet."
    />
  {:else}
    <div class="overflow-x-auto">
      <Table striped spacing="small">
        <TableHeader>
          <TableHeading>Batch</TableHeading>
          <TableHeading>Channel</TableHeading>
          <TableHeading>Claimed</TableHeading>
          <TableHeading>Redeemed</TableHeading>
          <TableHeading>Created by</TableHeading>
          <TableHeading>Status</TableHeading>
          <TableHeading>Created</TableHeading>
          <TableHeading><span class="sr-only">Actions</span></TableHeading>
        </TableHeader>
        <TableBody>
          {#each batches as batch (batch.id)}
            <TableRow>
              <TableCell>
                <span class="font-mono" title={batch.id}>{shortId(batch.id)}</span>
                <CopyButton value={batch.id} label="Copy batch ID" />
              </TableCell>
              <TableCell class="font-mono break-all" title="Guild {batch.guildId}">{batch.channelId}</TableCell>
              <TableCell>{formatNumber(batch.claimed)} / {formatNumber(batch.maxClaims)}</TableCell>
              <TableCell>{formatNumber(batch.used)}</TableCell>
              <TableCell class="font-mono break-all">{batch.createdByDiscordUserId}</TableCell>
              <TableCell title={formatDateTime(batch.cancelledAt)}>
                {#if batch.cancelledAt}
                  <Badge size="small" color="secondary">Cancelled</Badge>
                {:else}
                  <Badge size="small" color="success">Open</Badge>
                {/if}
              </TableCell>
              <TableCell title={formatDateTime(batch.createdAt)}>{formatRelative(batch.createdAt)}</TableCell>
              <TableCell>
                {#if !batch.cancelledAt}
                  <Button size="small" variant="outline" color="danger" onclick={() => cancel(batch)}>Cancel</Button>
                {:else if unused(batch) > 0}
                  <Button size="small" variant="outline" color="secondary" onclick={() => cancel(batch)}
                    >Revoke unused</Button
                  >
                {/if}
              </TableCell>
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </div>
  {/if}
</section>

<section>
  <Heading size="small" tag="h2" class="mb-1">Claims</Heading>
  <Text color="muted" class="mb-3">Each Discord user can hold one claim; it becomes redeemed when they sign up.</Text>
  {#if claims.length === 0}
    <EmptyState
      loading={!claimsLoaded && !claimsFailed}
      failed={claimsFailed}
      onRetry={loadClaims}
      message="No invites claimed yet."
    />
  {:else}
    <div class="overflow-x-auto">
      <Table striped spacing="small">
        <TableHeader>
          <TableHeading>Discord user</TableHeading>
          <TableHeading>Batch</TableHeading>
          <TableHeading>Redeemed</TableHeading>
          <TableHeading>Claimed</TableHeading>
          <TableHeading class="w-12"><span class="sr-only">Actions</span></TableHeading>
        </TableHeader>
        <TableBody>
          {#each claims as claim (claim.id)}
            <TableRow>
              <TableCell class="break-all">
                <div class="flex flex-col">
                  <span>{claim.discordUsername ?? '—'}</span>
                  <span class="font-mono text-xs text-gray-500 dark:text-gray-400">{claim.discordUserId}</span>
                </div>
              </TableCell>
              <TableCell class="font-mono" title={claim.batchId ?? undefined}>
                {claim.batchId ? shortId(claim.batchId) : '—'}
              </TableCell>
              <TableCell title={formatDateTime(claim.inviteUsedAt)}>
                <BooleanBadge value={claim.inviteUsed} yes="Signed up" no="No" />
              </TableCell>
              <TableCell title={formatDateTime(claim.createdAt)}>{formatRelative(claim.createdAt)}</TableCell>
              <TableCell>
                {#if !claim.inviteUsed}
                  <IconButton
                    icon={mdiAccountRemoveOutline}
                    aria-label="Revoke the claim of {claim.discordUsername ?? claim.discordUserId}"
                    variant="ghost"
                    color="danger"
                    size="small"
                    onclick={() => revoke(claim)}
                  />
                {/if}
              </TableCell>
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </div>
  {/if}
</section>
