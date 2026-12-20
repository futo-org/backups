<script lang="ts">
  import {
    closeStorageOffer,
    getStorageOfferClaims,
    type StorageOfferClaimsDto,
    type StorageOfferDto,
  } from '$lib/api/fetch-client';
  import { describeFreeStorage } from '$lib/billing/entitlement';
  import { confirmRevokeEntitlement, withdrawStorageCredit } from '$lib/billing/revoke';
  import CopyButton from '$lib/components/CopyButton.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import StorageTable from '../StorageTable.svelte';
  import { formatDateTime } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import { Button, Link, Modal, ModalBody, ModalFooter, modalManager, toastManager } from '@immich/ui';
  import { mdiPencilOutline } from '@mdi/js';
  import { onMount } from 'svelte';
  import { allowance, audience, expiry, labels, offerStatus, subscriptionLabel } from './offer';

  type Claim = StorageOfferClaimsDto['claims'][number];
  const {
    offer,
    onChange,
    onEdit,
    onClose,
  }: { offer: StorageOfferDto; onChange: () => Promise<void>; onEdit: () => void; onClose: () => void } = $props();
  let history = $state<StorageOfferClaimsDto['history']>([]);
  let showHistory = $state(false);
  let query = $state('');
  let claims = $state<Claim[]>([]);
  const visible = $derived(
    claims.filter((c) =>
      [c.email ?? 'Deleted account', c.discordUserId].some((s) => s.toLowerCase().includes(query.trim().toLowerCase())),
    ),
  );
  const grantState = (claim: Claim) =>
    !claim.entitlementId && !claim.creditId
      ? 'Removed'
      : claim.revokedAt
        ? 'Revoked'
        : claim.endsAt && Date.parse(claim.endsAt) <= Date.now()
          ? 'Expired'
          : 'Current';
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
      ({ claims, history } = await getStorageOfferClaims(offer.id));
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
    if (claim.creditId && claim.userId) {
      if (await withdrawStorageCredit(claim.userId, claim.creditId)) {
        await load();
        await onChange();
      }
      return;
    }
    if (!claim.entitlementId) return;
    const revoked = await confirmRevokeEntitlement({ id: claim.entitlementId, email: claim.email, domain: null });
    if (revoked) {
      claim.revokedAt = revoked.revokedAt;
    }
  };
</script>

<Modal title={offer.name} size="giant" icon={false} {onClose} closeOnEsc={!closing}>
  <ModalBody>
    <p class="text-sm">{status === 'Open' ? 'New claims' : 'Last terms'} · {describeFreeStorage(offer)}</p>
    <div class="my-4 flex gap-6 border-b text-sm font-medium">
      {#each [false, true] as log (log)}
        <button
          aria-pressed={showHistory === log}
          class="cursor-pointer border-b-2 border-transparent pb-3 aria-pressed:border-primary aria-pressed:text-primary"
          onclick={() => (showHistory = log)}
        >
          {log ? 'Change history' : 'Claims (' + (loading ? offer.claimCount : claims.length) + ')'}
        </button>
      {/each}
    </div>
    {#if failed || loading}
      <EmptyState {loading} {failed} onRetry={load} message="No claims yet" />
    {:else if showHistory}
      <div class="divide-y text-sm">
        {#if offer.closedAt}<div class="py-4">Closed by {offer.closedBy} · {formatDateTime(offer.closedAt)}</div>{/if}
        {#each history.toReversed() as edit, i (i)}
          {@const next = history[history.length - i] ?? offer}
          <div class="space-y-1 py-4">
            <h3 class="font-semibold">
              Version {history.length + 1 - i} · {edit.upgraded ? edit.upgraded + ' upgraded' : 'New claims only'}
            </h3>
            <p>{formatDateTime(edit.changedAt)} · {edit.changedBy}</p>
            <p>Changed {Array.from(new Set(edit.changedFields.map((k) => labels[k] ?? k))).join(', ')}</p>
            {#if edit.name !== next.name}<p class="wrap-anywhere">{edit.name} → {next.name}</p>{/if}
            {#if describeFreeStorage(edit) !== describeFreeStorage(next)}
              <p>{describeFreeStorage(edit)} → {describeFreeStorage(next)}</p>
            {/if}
          </div>
        {/each}
        <div class="space-y-1 py-4">
          <h3 class="font-semibold">Offer created</h3>
          <p>{formatDateTime(offer.createdAt)} · {offer.createdBy}</p>
          <p>{describeFreeStorage(history[0] ?? offer)}</p>
        </div>
      </div>
    {:else}
      <div class="mb-4 space-y-3 text-sm">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <p>{status} · {audience(offer)} · {email}{offer.emailTemplate ? ' email' : ''}</p>
          <span>{claims.filter((c) => grantState(c) === 'Current').length} current grants</span>
        </div>
        <details class="rounded-lg border p-3" open={!claims.length && status === 'Open'}>
          <summary class="cursor-pointer font-medium text-primary"
            >{status === 'Open' ? 'Post in Discord and view eligibility' : 'View eligibility'}</summary
          >
          <div class="mt-3 max-h-44 space-y-2 overflow-auto wrap-anywhere">
            {#if status === 'Open'}
              <p>
                Run <code>/storage-offer</code> in the intended Discord channel and paste this offer ID. Everyone who can
                read the channel can see the button. Eligible people review the terms privately.
              </p>
              <div class="flex items-center gap-2">
                <code class="min-w-0 break-all">{offer.id}</code><CopyButton value={offer.id} label="Copy offer ID" />
              </div>
            {/if}
            {#if offer.roleIds.length}<p>Roles · {offer.roleIds.join(', ')}</p>{/if}
            {#if offer.discordUserIds.length}<p>People · {offer.discordUserIds.join(', ')}</p>{/if}
          </div>
        </details>
        {#if claims.length}
          <input
            type="search"
            class="h-10 w-full max-w-xs rounded-lg border px-3"
            aria-label="Find an account"
            placeholder="Search by email or Discord ID"
            bind:value={query}
          />
        {/if}
      </div>
      {#if !visible.length}
        <EmptyState message={claims.length ? 'No matching accounts.' : 'No one has claimed this offer yet.'} />
      {:else}
        <StorageTable
          headings={['Account', 'Claimed', 'Allowance', 'Subscription', 'Expires', 'Grant status', 'Actions']}
        >
          {#each visible as claim (claim.discordUserId)}
            {@const state = grantState(claim)}
            <tr>
              <td>
                {#if claim.userId}<Link href="/users/{claim.userId}">{claim.email}</Link>{:else}Deleted account{/if}
                <div class="mt-1 text-xs opacity-70">{claim.discordUserId}</div>
              </td>
              <td data-label="Claimed" title={formatDateTime(claim.claimedAt)}>{expiry(claim.claimedAt)}</td>
              <td data-label="Allowance"
                >{claim.freeGigabytes ? allowance(claim.freeGigabytes, !!claim.creditId) : '—'}
                {#if claim.storedBytes !== null}<div class="mt-1 text-xs opacity-70">
                    {gb.format(claim.storedBytes / 1_000_000_000)} GB stored
                  </div>{/if}
              </td>
              <td data-label="Subscription"
                >{claim.creditId ? 'One-time credits' : claim.entitlementId ? subscriptionLabel(claim) : '—'}</td
              >
              <td data-label="Expires">{claim.entitlementId || claim.creditId ? expiry(claim.endsAt) : '—'}</td>
              <td data-label="Grant status"
                ><span class={state === 'Current' ? 'text-emerald-700 dark:text-emerald-300' : 'opacity-70'}
                  >{state}</span
                ></td
              >
              <td
                >{#if state === 'Current'}<button
                    class="cursor-pointer text-red-700 hover:underline dark:text-red-300"
                    onclick={() => revoke(claim)}>{claim.creditId ? 'Withdraw unused' : 'Revoke'}</button
                  >{/if}</td
              >
            </tr>
          {/each}
        </StorageTable>
        <p class="mt-3 text-xs opacity-75">
          Family owners’ storage includes all members. Revoking a grant won’t allow a second claim.
        </p>
      {/if}
    {/if}
  </ModalBody>
  <ModalFooter>
    <div class="flex w-full justify-between gap-2">
      {#if status === 'Open'}
        <Button color="danger" variant="ghost" disabled={closing} onclick={close}>Close offer</Button>
        <Button leadingIcon={mdiPencilOutline} disabled={closing} onclick={onEdit}>Edit offer</Button>
      {:else}<Button variant="outline" onclick={onClose}>Done</Button>{/if}
    </div>
  </ModalFooter>
</Modal>
