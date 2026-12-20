<script lang="ts">
  import {
    closeStorageOffer,
    getStorageOfferClaims,
    type StorageOfferClaimsDto,
    type StorageOfferDto,
  } from '$lib/api/fetch-client';
  import { describeFreeStorage } from '$lib/billing/entitlement';
  import { confirmRevokeEntitlement } from '$lib/billing/revoke';
  import CopyButton from '$lib/components/CopyButton.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { formatDateTime } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import {
    Badge,
    Button,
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
  import { onMount } from 'svelte';
  import { audience, offerStatus } from './offer';

  type Claim = StorageOfferClaimsDto['claims'][number];
  const { offer, onChange }: { offer: StorageOfferDto; onChange: () => Promise<void> } = $props();
  let claims = $state<Claim[]>([]);
  let loading = $state(true);
  let failed = $state(false);
  let closing = $state(false);
  const status = $derived(offerStatus(offer));
  const email = $derived(
    offer.emailTemplate === 'thank_you' ? 'Thank you' : offer.emailTemplate === 'generic' ? 'Generic' : 'No email',
  );
  const gb = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

  const load = async () => {
    loading = true;
    failed = false;
    try {
      ({ claims } = await getStorageOfferClaims(offer.id));
    } catch (error) {
      failed = true;
      handleError(error, 'Failed to load claims');
    } finally {
      loading = false;
    }
  };
  onMount(load);

  const close = async () => {
    if (
      !(await modalManager.showDialog({
        title: 'Close offer',
        prompt: 'Stop new claims permanently? Everyone who has claimed storage will keep it under the original terms.',
        confirmText: 'Close offer',
        confirmColor: 'danger',
      }))
    )
      return;
    closing = true;
    try {
      await closeStorageOffer(offer.id);
      toastManager.success('Offer closed. Existing allowances are unchanged.');
      await onChange();
    } catch (error) {
      handleError(error, 'Failed to close offer');
    } finally {
      closing = false;
    }
  };

  const revoke = async (claim: Claim) => {
    if (!claim.entitlementId) return;
    const revoked = await confirmRevokeEntitlement({ id: claim.entitlementId, email: claim.email, domain: null });
    if (revoked) {
      claim.revokedAt = revoked.revokedAt;
    }
  };
</script>

<PageHeader
  title={offer.name}
  description={describeFreeStorage(offer)}
  back={{ href: '/billing/free-storage/offers', label: 'Discord offers' }}
>
  {#snippet actions()}
    {#if status === 'Open'}
      <Button variant="outline" color="danger" disabled={closing} onclick={close}>Close offer</Button>
    {/if}
  {/snippet}
</PageHeader>

<div class="mb-7 grid gap-5 rounded-xl border p-5 text-sm lg:grid-cols-2">
  <div class="min-w-0 space-y-2">
    <div class="flex flex-wrap items-center gap-2">
      <Badge size="small" color={status === 'Open' ? 'success' : 'secondary'}>{status}</Badge>
      <span class="font-medium">{audience(offer)}</span>
      <span class="text-slate-500">·</span>
      <span>{email}{offer.emailTemplate ? ' email' : ''}</span>
    </div>
    <p class="wrap-anywhere text-slate-600 dark:text-slate-300">
      Created by {offer.createdBy} on {formatDateTime(offer.createdAt)}
    </p>
    {#if offer.closedAt}<p>Closed by {offer.closedBy} on {formatDateTime(offer.closedAt)}</p>{/if}
    <details>
      <summary class="cursor-pointer font-medium text-primary">View eligible Discord IDs</summary>
      <div class="mt-2 max-h-40 space-y-1 overflow-auto break-words">
        {#if offer.roleIds.length}<p>Roles · {offer.roleIds.join(', ')}</p>{/if}
        {#if offer.discordUserIds.length}<p>People · {offer.discordUserIds.join(', ')}</p>{/if}
      </div>
    </details>
  </div>
  {#if status === 'Open'}
    <div class="min-w-0 space-y-2">
      <h2 class="font-semibold">Post the claim button</h2>
      <p>
        In the Discord text channel where you want to post, run <code>/storage-offer</code> and paste this ID into the
        <code>offer</code> field.
      </p>
      <div class="flex items-center gap-2">
        <code class="min-w-0 rounded bg-slate-100 px-2 py-1 break-all dark:bg-slate-800">{offer.id}</code>
        <CopyButton value={offer.id} label="Copy offer ID" />
      </div>
    </div>
  {:else}
    <p>No new claims are accepted. Existing allowances keep their original terms.</p>
  {/if}
</div>

<h2 class="mb-1 text-lg font-semibold">
  {failed || loading ? 'Claims' : `Claims (${claims.length})`}
</h2>
<p class="mb-4 text-sm text-slate-600 dark:text-slate-300">
  For family owners, storage includes all family members. Revoking a grant won’t let either account claim again.
</p>
{#if !claims.length}
  <EmptyState {loading} {failed} onRetry={load} message="No one has claimed this offer yet." />
{:else}
  <div class="overflow-x-auto">
    <Table
      striped
      spacing="small"
      class="min-w-[57rem] [&_th]:px-1 [&_tr]:grid [&_tr]:grid-cols-[1fr_12rem_8rem_12rem_6rem_7rem]"
    >
      <TableHeader>
        <TableHeading>Account</TableHeading><TableHeading>Discord user ID</TableHeading><TableHeading
          >Stored now</TableHeading
        >
        <TableHeading>Claimed</TableHeading><TableHeading>Grant</TableHeading><TableHeading
          ><span class="sr-only">Actions</span></TableHeading
        >
      </TableHeader>
      <TableBody>
        {#each claims as claim (claim.discordUserId)}
          {@const ended = !!offer.endsAt && new Date(offer.endsAt).getTime() <= Date.now()}
          <TableRow>
            <TableCell class="break-normal wrap-anywhere">
              {#if claim.userId}
                <Link href="/users/{claim.userId}">{claim.email}</Link>
              {:else}
                Deleted account
              {/if}
            </TableCell>
            <TableCell class="break-normal">{claim.discordUserId}</TableCell>
            <TableCell class="break-normal"
              >{claim.storedBytes === null ? '—' : `${gb.format(claim.storedBytes / 1_000_000_000)} GB`}</TableCell
            >
            <TableCell class="break-normal">{formatDateTime(claim.claimedAt)}</TableCell>
            <TableCell
              ><Badge size="small" color={!claim.entitlementId || claim.revokedAt || ended ? 'secondary' : 'success'}
                >{!claim.entitlementId ? 'Removed' : claim.revokedAt ? 'Revoked' : ended ? 'Expired' : 'Granted'}</Badge
              ></TableCell
            >
            <TableCell>
              {#if claim.entitlementId && !claim.revokedAt && !ended}
                <Button size="small" variant="ghost" color="danger" onclick={() => revoke(claim)}>Revoke</Button>
              {/if}
            </TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  </div>
{/if}
