<script lang="ts">
  import {
    getUserBillingEntitlements,
    type BillingEntitlementDto,
    type UserBillingEntitlementsDto,
    type UserDto,
  } from '$lib/api/fetch-client';
  import EntitlementGrantModal from '$lib/billing/EntitlementGrantModal.svelte';
  import { describeFreeStorage, entitlementStatus, storageAllowance } from '$lib/billing/entitlement';
  import { confirmRevokeEntitlement, withdrawStorageCredit } from '$lib/billing/revoke';
  import EmptyState from '$lib/components/EmptyState.svelte';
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
  import UserSection from './UserSection.svelte';

  const { user, class: className }: { user: UserDto; class?: string } = $props();

  let data = $state<UserBillingEntitlementsDto>();
  let failed = $state(false);

  const load = async () => {
    failed = false;
    try {
      data = await getUserBillingEntitlements(user.id);
    } catch (error) {
      failed = true;
      handleError(error, 'Failed to load free storage');
    }
  };

  const grant = async (credit = false) => {
    const result = await modalManager.show(EntitlementGrantModal, {
      user,
      familyMember: !!data?.familyOwnerId,
      creditBalance: credit ? (data?.storageCredits?.available ?? 0) : undefined,
    });
    if (!result) {
      return;
    }
    if (credit) {
      if (result === 'failed') toastManager.warning('Credits issued. Email delivery could not be confirmed.');
      else if (result === 'skipped') toastManager.warning('Credits issued. The notification was skipped.');
      else toastManager.success('Storage credits issued');
    } else if (result === 'failed') {
      toastManager.warning('Storage granted. We could not confirm that the email was sent.');
    } else if (result === 'skipped') {
      toastManager.warning('Storage granted without email. Email is disabled or the address is suppressed.');
    } else {
      toastManager.success(result === 'queued' ? 'Storage granted and email queued' : 'Free storage granted');
    }
    await load();
  };

  const revoke = async (entitlement: BillingEntitlementDto) => {
    if (await confirmRevokeEntitlement(entitlement)) {
      await load();
    }
  };

  onMount(load);
</script>

<UserSection title="Free storage" class={className}>
  {#snippet actions()}
    <Button size="small" variant="outline" disabled={!data} onclick={() => grant(true)}>Issue credits</Button>
    <Button size="small" variant="outline" leadingIcon={mdiGiftOutline} disabled={!data} onclick={() => grant()}
      >Grant free storage</Button
    >
  {/snippet}
  {#if !data}
    <EmptyState loading={!failed} {failed} onRetry={load} message="" />
  {:else}
    <div class="space-y-3">
      {#if data.familyOwnerId}
        <p class="text-sm">
          The <Link href="/users/{data.familyOwnerId}">family owner</Link> provides the current allowance. This user’s grants
          apply when they pay for themselves.
        </p>
      {/if}
      <p>
        {#if data.current}
          <Badge size="small" color={data.current.overQuota ? 'warning' : 'success'}
            >{describeFreeStorage(data.current)}</Badge
          >
          {#if data.current.overQuota}
            <span class="ml-2 text-sm">Usage exceeds the allowance</span>
          {/if}
        {:else}
          No allowance in use
        {/if}
      </p>
      {#if data.storageCredits}
        {@const balance = data.storageCredits}
        <div class="space-y-3 rounded-lg border p-4 text-sm">
          <div class="flex flex-wrap items-baseline justify-between gap-2">
            <h3 class="font-medium">Storage credits</h3>
            <strong class="text-base tabular-nums"
              >{(balance.available / 1000).toLocaleString()} GB-months available</strong
            >
          </div>
          {#if balance.covered && balance.periodEnd}
            <p>
              {(balance.covered / 1000).toLocaleString()} GB-months already funded through {formatUtcDate(
                balance.periodEnd,
              )} UTC.
            </p>
          {/if}
          <div class="divide-y">
            {#each balance.history as lot (lot.id)}
              <div class="flex flex-wrap items-center justify-between gap-2 py-2">
                <div>
                  <p class="font-medium">
                    {(lot.amount / 1000).toLocaleString()} GB-months · {lot.source === 'staff'
                      ? 'Direct grant'
                      : lot.source === 'offer'
                        ? 'Discord offer'
                        : 'Purchase'}
                  </p>
                  <p class="text-xs opacity-75">
                    {formatUtcDate(lot.createdAt)} · {(lot.spent / 1000).toLocaleString()} used · {lot.revokedAt
                      ? 'Withdrawn'
                      : lot.endsAt
                        ? (Date.parse(lot.endsAt) <= Date.now() ? 'Expired ' : 'Expires ') +
                          formatUtcDate(lot.endsAt) +
                          ' UTC'
                        : 'Never expires'}
                  </p>
                </div>
                {#if lot.available > 0 && lot.source !== 'purchase'}
                  <Button
                    variant="ghost"
                    color="danger"
                    size="small"
                    onclick={async () => {
                      if (await withdrawStorageCredit(user.id, lot.id)) await load();
                    }}>Withdraw unused</Button
                  >
                {/if}
              </div>
            {/each}
          </div>
        </div>
      {/if}
      {#if data.entitlements.length > 0}
        <div class="overflow-x-auto">
          <Table
            striped
            spacing="small"
            class="min-w-[40rem] [&_th]:px-1 [&_tr]:grid [&_tr]:grid-cols-[repeat(5,minmax(0,1fr))_6rem]"
          >
            <TableHeader>
              <TableHeading>Source</TableHeading>
              <TableHeading>Allowance</TableHeading>
              <TableHeading>Subscription</TableHeading>
              <TableHeading>Status</TableHeading>
              <TableHeading>Created</TableHeading>
              <TableHeading><span class="sr-only">Actions</span></TableHeading>
            </TableHeader>
            <TableBody>
              {#each data.entitlements as entitlement (entitlement.id)}
                {@const status = entitlementStatus(entitlement, !!data.familyOwnerId)}
                <TableRow>
                  <TableCell title={entitlement.reason}>
                    {entitlement.domain ? `@${entitlement.domain}` : 'This user'}
                  </TableCell>
                  <TableCell>
                    {storageAllowance(entitlement.freeGigabytes)}
                  </TableCell>
                  <TableCell
                    >{entitlement.requiresSubscription ? 'Required' : 'Optional'}
                    {#if entitlement.requiresSubscription}
                      <div class="text-xs break-normal text-gray-500 dark:text-gray-400">
                        {entitlement.keepMinimum ? 'Base price applies' : 'Base price waived'}
                      </div>
                    {/if}
                  </TableCell>
                  <TableCell>
                    <Badge size="small" color={status.color}>{status.label}</Badge>
                    <div class="text-xs break-normal text-gray-500 dark:text-gray-400">
                      {#if entitlement.revokedAt}
                        {formatUtcDate(entitlement.revokedAt)}
                      {:else}
                        {entitlement.endsAt ? `Until ${formatUtcDate(entitlement.endsAt)}` : 'No expiry'}
                      {/if}
                    </div>
                  </TableCell>
                  <TableCell title={formatDateTime(entitlement.createdAt)}>
                    <div class="text-sm break-normal">{formatRelative(entitlement.createdAt)}</div>
                    <div class="text-xs text-gray-500 dark:text-gray-400">by {entitlement.createdBy}</div>
                  </TableCell>
                  <TableCell>
                    {#if !entitlement.domain && !entitlement.revokedAt}
                      <Button size="small" variant="ghost" color="danger" onclick={() => revoke(entitlement)}
                        >Revoke</Button
                      >
                    {/if}
                  </TableCell>
                </TableRow>
              {/each}
            </TableBody>
          </Table>
        </div>
      {/if}
    </div>
  {/if}
</UserSection>
