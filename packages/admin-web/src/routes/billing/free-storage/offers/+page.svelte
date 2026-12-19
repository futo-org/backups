<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { listStorageOffers, type StorageOfferDto } from '$lib/api/fetch-client';
  import { describeFreeStorage } from '$lib/billing/entitlement';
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
  import { mdiPlus } from '@mdi/js';
  import { onMount } from 'svelte';
  import CreateOfferModal from './CreateOfferModal.svelte';
  import OfferDetails from './OfferDetails.svelte';
  import { audience, offerStatus } from './offer';

  let offers = $state<StorageOfferDto[]>([]);
  let loading = $state(true);
  let failed = $state(false);
  const selected = $derived(offers.find((offer) => offer.id === page.url.searchParams.get('offer')));

  const load = async () => {
    loading = true;
    failed = false;
    try {
      ({ offers } = await listStorageOffers());
    } catch (error) {
      failed = true;
      handleError(error, 'Failed to load Discord offers');
    } finally {
      loading = false;
    }
  };

  onMount(load);

  const create = async () => {
    const offer = await modalManager.show(CreateOfferModal, {});
    if (offer) {
      offers = [offer, ...offers];
      toastManager.success('Offer created. You can now post it in Discord.');
      await goto(`?offer=${offer.id}`);
    }
  };
</script>

{#if selected}
  {#key selected.id}
    <OfferDetails offer={selected} onChange={load} />
  {/key}
{:else}
  <PageHeader
    title="Discord offers"
    back={{ href: '/billing/free-storage', label: 'Free storage' }}
    description="Let selected Discord members claim storage on their linked account."
  >
    {#snippet actions()}
      <Button leadingIcon={mdiPlus} onclick={create}>Create offer</Button>
    {/snippet}
  </PageHeader>
  {#if !offers.length}
    <EmptyState {loading} {failed} onRetry={load} message="Create an offer, then post its claim button in Discord." />
  {:else}
    <div class="overflow-x-auto">
      <Table
        striped
        spacing="small"
        class="min-w-[56rem] [&_th]:px-1 [&_tr]:grid [&_tr]:grid-cols-[1.3fr_2fr_1fr_5rem_6rem_8rem]"
      >
        <TableHeader>
          <TableHeading>Offer</TableHeading><TableHeading>Allowance</TableHeading><TableHeading>Eligible</TableHeading>
          <TableHeading>Claims</TableHeading><TableHeading>Status</TableHeading><TableHeading>Created</TableHeading>
        </TableHeader>
        <TableBody>
          {#each offers as offer (offer.id)}
            {@const status = offerStatus(offer)}
            <TableRow>
              <TableCell class="break-normal wrap-anywhere"
                ><Link href="?offer={offer.id}">{offer.name}</Link></TableCell
              >
              <TableCell class="break-normal">{describeFreeStorage(offer)}</TableCell>
              <TableCell class="break-normal">{audience(offer)}</TableCell>
              <TableCell>{offer.claimCount}</TableCell>
              <TableCell
                ><Badge size="small" color={status === 'Open' ? 'success' : 'secondary'}>{status}</Badge></TableCell
              >
              <TableCell class="break-normal">{formatDateTime(offer.createdAt)}</TableCell>
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </div>
  {/if}
{/if}
