<script lang="ts">
  import { listBillingEntitlements, type BillingEntitlementDto } from '$lib/api/fetch-client';
  import EntitlementGrantModal from '$lib/billing/EntitlementGrantModal.svelte';
  import { entitlementStatus, storageAllowance } from '$lib/billing/entitlement';
  import { confirmRevokeEntitlement } from '$lib/billing/revoke';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { formatDateTime, formatRelative, formatUtcDate } from '$lib/utils/format';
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
  import { mdiGiftOutline } from '@mdi/js';
  import { onMount } from 'svelte';

  let entitlements = $state<BillingEntitlementDto[]>([]);
  let loading = $state(true);
  let failed = $state(false);

  const load = async () => {
    loading = true;
    failed = false;
    try {
      ({ entitlements } = await listBillingEntitlements());
    } catch (error) {
      failed = true;
      handleError(error, 'Failed to load free storage');
    } finally {
      loading = false;
    }
  };

  onMount(load);

  const grantToDomain = async () => {
    if (await modalManager.show(EntitlementGrantModal, {})) {
      toastManager.success('Free storage granted');
      await load();
    }
  };

  const revoke = async (entitlement: BillingEntitlementDto) => {
    const revoked = await confirmRevokeEntitlement(entitlement);
    if (revoked) {
      entitlements = entitlements.map((item) => (item.id === revoked.id ? revoked : item));
    }
  };
</script>

<PageHeader
  title="Free storage"
  description="Grant a storage allowance on a user’s page or unlimited storage to an email domain. Families share the owner’s allowance."
>
  {#snippet actions()}
    <Button variant="outline" href="/billing/free-storage/offers">Discord offers</Button>
    <Button leadingIcon={mdiGiftOutline} onclick={grantToDomain}>Grant to domain</Button>
  {/snippet}
</PageHeader>

{#if entitlements.length === 0}
  <EmptyState {loading} {failed} onRetry={load} message="No free storage granted yet." />
{:else}
  <div class="overflow-x-auto">
    <Table
      striped
      spacing="small"
      class="min-w-[60rem] [&_th]:px-1 [&_tr]:grid [&_tr]:grid-cols-[2fr_7rem_8rem_8rem_6rem_1.6fr_8rem_6rem]"
    >
      <TableHeader>
        <TableHeading>Target</TableHeading>
        <TableHeading>Allowance</TableHeading>
        <TableHeading>Subscription</TableHeading>
        <TableHeading>Expires</TableHeading>
        <TableHeading>Status</TableHeading>
        <TableHeading>Reason</TableHeading>
        <TableHeading>Created</TableHeading>
        <TableHeading><span class="sr-only">Actions</span></TableHeading>
      </TableHeader>
      <TableBody>
        {#each entitlements as entitlement (entitlement.id)}
          {@const status = entitlementStatus(entitlement)}
          <TableRow>
            <TableCell class="break-normal wrap-anywhere">
              {#if entitlement.domain}
                @{entitlement.domain}
              {:else if entitlement.userId}
                <Link href="/users/{entitlement.userId}">{entitlement.email ?? entitlement.userId}</Link>
              {/if}
            </TableCell>
            <TableCell>{storageAllowance(entitlement.freeGigabytes)}</TableCell>
            <TableCell
              >{entitlement.requiresSubscription ? 'Required' : 'Optional'}
              {#if entitlement.requiresSubscription}
                <div class="text-xs break-normal text-gray-500 dark:text-gray-400">
                  {entitlement.keepMinimum ? 'Base price applies' : 'Base price waived'}
                </div>
              {/if}</TableCell
            >
            <TableCell class="break-normal"
              >{entitlement.endsAt ? formatUtcDate(entitlement.endsAt) : 'Never'}</TableCell
            >
            <TableCell>
              <Badge
                size="small"
                color={status.color}
                title={entitlement.revokedAt
                  ? `${formatDateTime(entitlement.revokedAt)} by ${entitlement.revokedBy ?? 'unknown'}`
                  : undefined}>{status.label}</Badge
              >
            </TableCell>
            <TableCell class="break-normal wrap-anywhere">{entitlement.reason}</TableCell>
            <TableCell title={formatDateTime(entitlement.createdAt)}>
              <div class="break-normal">{formatRelative(entitlement.createdAt)}</div>
              <div class="text-xs text-gray-500 dark:text-gray-400">by {entitlement.createdBy}</div>
            </TableCell>
            <TableCell>
              {#if !entitlement.revokedAt}
                <Button size="small" variant="ghost" color="danger" onclick={() => revoke(entitlement)}>Revoke</Button>
              {/if}
            </TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  </div>
{/if}
