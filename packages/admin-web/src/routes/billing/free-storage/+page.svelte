<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import {
    listBillingEntitlements,
    listStorageOffers,
    type BillingEntitlementDto,
    type StorageOfferDto,
  } from '$lib/api/fetch-client';
  import EntitlementGrantModal from '$lib/billing/EntitlementGrantModal.svelte';
  import { entitlementStatus } from '$lib/billing/entitlement';
  import { confirmRevokeEntitlement } from '$lib/billing/revoke';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { formatDateTime } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import { Button, Icon, modalManager, toastManager } from '@immich/ui';
  import {
    mdiAccountOutline,
    mdiChevronRight,
    mdiDomain,
    mdiEyeOutline,
    mdiGiftOutline,
    mdiInformationOutline,
    mdiMagnify,
    mdiPencilOutline,
    mdiPlus,
  } from '@mdi/js';
  import { onMount } from 'svelte';
  import OfferModal from './offers/OfferModal.svelte';
  import OfferDetails from './offers/OfferDetails.svelte';
  import { allowance, audience, expiry, offerStatus, subscriptionLabel } from './offers/offer';
  import StorageTable from './StorageTable.svelte';

  let offers = $state<StorageOfferDto[]>([]);
  let entitlements = $state<BillingEntitlementDto[]>([]);
  let loading = $state(true);
  let failed = $state(false);
  let search = $state('');
  let status = $state('');
  const active = $derived(page.url.searchParams.get('tab') ?? 'offers');
  const direct = $derived(entitlements.filter((item) => item.userId));
  const domains = $derived(entitlements.filter((item) => item.domain));
  const tabs = $derived([
    { id: 'offers', label: 'Discord offers', icon: mdiGiftOutline, count: offers.length },
    { id: 'direct', label: 'Direct grants', icon: mdiAccountOutline, count: direct.length },
    { id: 'domains', label: 'Domains', icon: mdiDomain, count: domains.length },
  ]);
  const selected = $derived(offers.find((offer) => offer.id === page.url.searchParams.get('offer')));
  const needle = $derived(search.trim().toLowerCase());
  const filtered = $derived(
    offers.filter((offer) => offer.name.toLowerCase().includes(needle) && (!status || offerStatus(offer) === status)),
  );
  const grants = $derived(
    (active === 'domains' ? domains : direct).filter((g) =>
      [g.domain, g.reason, g.email, g.userId].some((text) => text?.toLowerCase().includes(needle)),
    ),
  );
  const showOffers = $derived(active === 'offers');
  const count = $derived(showOffers ? filtered.length : grants.length);
  const label = $derived(showOffers ? 'offer' : active === 'domains' ? 'domain' : 'grant');

  const load = async () => {
    loading = true;
    failed = false;
    try {
      const [a, b] = await Promise.all([listStorageOffers(), listBillingEntitlements()]);
      offers = a.offers;
      entitlements = b.entitlements;
    } catch (error) {
      failed = true;
      handleError(error, 'Failed to load free storage');
    } finally {
      loading = false;
    }
  };
  onMount(load);

  const manage = async (offer?: StorageOfferDto) => {
    const saved = await modalManager.show(OfferModal, { offer });
    if (saved) {
      if (offer) {
        offers = offers.map((o) => (o.id === saved.id ? saved : o));
        toastManager.success('Offer updated');
      } else {
        offers = [saved, ...offers];
        toastManager.success('Offer created. You can now post it in Discord.');
        await goto('?offer=' + saved.id);
      }
    } else if (offer) await load();
  };

  const grantToDomain = async () => {
    if (await modalManager.show(EntitlementGrantModal, {})) {
      toastManager.success('Free storage granted');
      await load();
    }
  };

  const revoke = async (entitlement: BillingEntitlementDto) => {
    const revoked = await confirmRevokeEntitlement(entitlement);
    if (revoked) entitlements = entitlements.map((item) => (item.id === revoked.id ? revoked : item));
  };
</script>

<PageHeader title="Free storage">
  {#snippet actions()}
    {#if showOffers}
      <Button leadingIcon={mdiPlus} onclick={() => manage()}>Create offer</Button>
    {:else if active === 'domains'}
      <Button leadingIcon={mdiGiftOutline} onclick={grantToDomain}>Grant to domain</Button>
    {:else}
      <Button variant="outline" href="/users">Find a user to grant storage</Button>
    {/if}
  {/snippet}
</PageHeader>

<nav aria-label="Free storage types" class="mb-5 flex gap-4 border-b text-[13px] sm:gap-7 sm:text-sm">
  {#each tabs as tab (tab.id)}
    <a
      href={tab.id === 'offers' ? '/billing/free-storage' : '?tab=' + tab.id}
      aria-current={active === tab.id ? 'page' : undefined}
      onclick={() => {
        search = '';
        status = '';
      }}
      class="flex items-center gap-2 border-b-2 border-transparent py-3 font-medium hover:text-primary aria-[current=page]:border-primary aria-[current=page]:font-semibold aria-[current=page]:text-primary"
    >
      <Icon icon={tab.icon} size="1.15rem" class="hidden sm:block" />{tab.label}
      {#if !loading && !failed}<span class="hidden rounded-md bg-current/7 px-1.5 py-0.5 text-xs sm:inline"
          >{tab.count}</span
        >{/if}
    </a>
  {/each}
</nav>

<div class="mb-4 flex items-center gap-3 text-sm">
  <label class="flex h-10 w-80 min-w-0 items-center gap-2 rounded-lg border px-3 focus-within:border-primary">
    <Icon icon={mdiMagnify} size="1.2rem" class="shrink-0 text-slate-500" />
    <input
      type="search"
      aria-label={'Search ' + label + 's'}
      class="min-w-0 flex-1 bg-transparent outline-none"
      placeholder={active === 'direct' ? 'Search accounts or reasons' : 'Search ' + label + 's'}
      bind:value={search}
    />
  </label>
  {#if showOffers}
    <select aria-label="Offer status" bind:value={status} class="h-10 rounded-lg border bg-light px-3 dark:bg-subtle">
      <option value="">All statuses</option><option>Open</option><option>Closed</option><option>Expired</option>
    </select>
  {/if}
  {#if !loading && !failed}<span class="ml-auto hidden text-[13px] opacity-75 sm:block"
      >{count} {label}{count === 1 ? '' : 's'}</span
    >{/if}
</div>

{#snippet state(name: string, open: boolean)}
  <span
    class={[
      'inline-flex items-center gap-2 text-[13px] font-medium',
      open ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-500 dark:text-slate-300',
    ]}
  >
    <span class="size-2 rounded-full bg-current"></span>{name}
  </span>
{/snippet}

{#if loading || failed || !count}
  <EmptyState
    {loading}
    {failed}
    onRetry={load}
    message={search || status
      ? 'No matches. Try another search or filter.'
      : showOffers
        ? 'Create an offer, then post its claim button in Discord.'
        : 'No ' + label + 's yet.'}
  />
{:else if showOffers}
  <StorageTable headings={['Offer', 'Storage per claim', 'Subscription', 'Claims', 'Expires', 'Status', 'Actions']}>
    {#each filtered as offer (offer.id)}
      {@const current = offerStatus(offer)}
      <tr>
        <td
          ><a href="?offer={offer.id}" class="font-semibold hover:underline">{offer.name}</a>
          <div class="mt-1 text-[13px] opacity-70">{audience(offer)}</div>
        </td>
        <td data-label="Storage per claim" class="font-medium">{allowance(offer.freeGigabytes, offer.isCredit)}</td>
        <td data-label="Subscription">{subscriptionLabel(offer)}</td>
        <td data-label="Claims"
          ><a
            class="inline-flex items-center font-semibold text-primary hover:underline"
            aria-label={'View claims for ' + offer.name + ' (' + offer.claimCount + ')'}
            href="?offer={offer.id}">{offer.claimCount}<Icon icon={mdiChevronRight} size="1.1rem" /></a
          ></td
        >
        <td data-label="Expires"
          >{#if offer.isCredit}<span class="block">Claims · {expiry(offer.endsAt)}</span><span
              class="block text-xs opacity-75">Credits · {expiry(offer.creditExpiresAt ?? null)}</span
            >{:else}{expiry(offer.endsAt)}{/if}</td
        >
        <td data-label="Status">{@render state(current, current === 'Open')}</td>
        <td>
          {#if current === 'Open'}
            <button
              class="inline-flex cursor-pointer items-center gap-1.5 font-medium text-primary hover:underline"
              aria-label={'Edit ' + offer.name}
              onclick={() => manage(offer)}><Icon icon={mdiPencilOutline} size="1rem" />Edit</button
            >
          {:else}
            <a
              class="inline-flex items-center gap-1.5 font-medium text-primary hover:underline"
              aria-label={'View ' + offer.name}
              href="?offer={offer.id}"><Icon icon={mdiEyeOutline} size="1rem" />View</a
            >
          {/if}
        </td>
      </tr>
    {/each}
  </StorageTable>
  <p class="mt-3 flex items-start gap-2 text-[13px] opacity-75">
    <Icon icon={mdiInformationOutline} size="1.05rem" class="mt-0.5 shrink-0" />Offers show the terms for new claims.
    Select a claim count to see each account’s allowance.
  </p>
{:else}
  <StorageTable
    headings={[
      active === 'domains' ? 'Email domain' : 'Recipient',
      'Allowance',
      'Subscription',
      'Expires',
      'Status',
      'Actions',
    ]}
  >
    {#each grants as grant (grant.id)}
      {@const current = entitlementStatus(grant)}
      <tr>
        <td>
          {#if grant.domain}
            <strong>@{grant.domain}</strong>
          {:else if grant.userId}
            <a class="font-semibold text-primary hover:underline" href="/users/{grant.userId}"
              >{grant.email ?? grant.userId}</a
            >
          {/if}
          <div class="text-xs opacity-75">{grant.reason}</div>
          <div class="mt-1 text-xs opacity-70" title={'Created by ' + grant.createdBy}>
            {formatDateTime(grant.createdAt)}
          </div>
        </td>
        <td data-label="Allowance">{grant.freeGigabytes ? allowance(grant.freeGigabytes) : 'Unlimited'}</td>
        <td data-label="Subscription">{subscriptionLabel(grant)}</td>
        <td data-label="Expires">{expiry(grant.endsAt)}</td>
        <td
          data-label="Status"
          title={grant.revokedAt ? formatDateTime(grant.revokedAt) + ' by ' + grant.revokedBy : undefined}
          >{@render state(current.label, current.color === 'success')}</td
        >
        <td
          ><div class="flex flex-wrap gap-3">
            {#if !grant.revokedAt}<button
                onclick={() => revoke(grant)}
                class="cursor-pointer text-red-700 hover:underline dark:text-red-300">Revoke</button
              >{/if}
          </div></td
        >
      </tr>
    {/each}
  </StorageTable>
{/if}
{#if selected}
  {#key selected.id + ':' + selected.revision}
    <OfferDetails
      offer={selected}
      onChange={load}
      onEdit={() => manage(selected)}
      onClose={() => goto('/billing/free-storage', { replaceState: true, noScroll: true })}
    />
  {/key}
{/if}
