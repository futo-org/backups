<script lang="ts">
  import { getUserBilling, type UserBillingResponseDto } from '$lib/api/fetch-client';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import { formatBytes, formatMoney, formatUtcDate, formatUtcDateTime } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import {
    Badge,
    Button,
    modalManager,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeading,
    TableRow,
    toastManager,
  } from '@immich/ui';
  import { mdiCreditCardOutline } from '@mdi/js';
  import { onMount } from 'svelte';
  import UserBillingActionModal from './UserBillingActionModal.svelte';
  import UserSection from './UserSection.svelte';

  const { userId }: { userId: string } = $props();

  let billing = $state<UserBillingResponseDto['billing']>(null);
  let loaded = $state(false);
  let failed = $state(false);

  const statusBadges = {
    active: { color: 'success', label: 'Active' },
    new: { color: 'info', label: 'New' },
    inactive: { color: 'secondary', label: 'Inactive' },
  } as const;

  const load = async () => {
    failed = false;

    try {
      const result = await getUserBilling(userId);
      billing = result.billing;
      loaded = true;
    } catch (error) {
      failed = true;
      handleError(error, 'Failed to load billing');
    }
  };

  const openOperation = async (current: NonNullable<UserBillingResponseDto['billing']>) => {
    const isDone = await modalManager.show(UserBillingActionModal, { userId, billing: current });

    if (isDone) {
      toastManager.success('Billing operation completed');
      await load();
    }
  };

  onMount(load);
</script>

<UserSection title="Billing">
  {#snippet actions()}
    {#if billing}
      {@const current = billing}
      <Button size="small" variant="outline" leadingIcon={mdiCreditCardOutline} onclick={() => openOperation(current)}
        >Billing operation</Button
      >
    {/if}
  {/snippet}
  {#if !billing}
    <EmptyState loading={!loaded && !failed} {failed} onRetry={load} message="No billing customer." />
  {:else}
    <div class="space-y-3">
      <p class="break-all">
        {billing.provider === 'stripe' ? 'Stripe' : billing.provider}: {billing.providerCustomerId}
      </p>
      {#if billing.subscription}
        {@const badge = statusBadges[billing.subscription.status]}
        <p>
          <Badge size="small" color={badge.color}>{badge.label}</Badge>
          {#if billing.subscription.endedAt}
            Ended {formatUtcDate(billing.subscription.endedAt)}
          {:else if billing.subscription.cancelAt}
            Ends {formatUtcDate(billing.subscription.cancelAt)}
          {:else}
            Period ends {formatUtcDate(billing.subscription.currentPeriodEnd)}
          {/if}
        </p>
      {:else}
        <p>No subscription.</p>
      {/if}
      <details>
        <summary class="cursor-pointer">Daily usage</summary>
        {#if billing.usage.length === 0}
          <p>No usage recorded.</p>
        {:else}
          <Table striped spacing="small">
            <TableHeader>
              <TableHeading>Day</TableHeading>
              <TableHeading>Usage</TableHeading>
              <TableHeading>Stripe report</TableHeading>
            </TableHeader>
            <TableBody>
              {#each billing.usage as day (day.day)}
                <TableRow>
                  <TableCell>{formatUtcDate(day.day)}</TableCell>
                  <TableCell>{formatBytes(day.megabyteMonths * 1024 ** 2)}-months</TableCell>
                  <TableCell>
                    {#if day.reportedAt}
                      Reported
                    {:else if day.reportAttempts > 0}
                      Failed after {day.reportAttempts} attempts: {day.lastReportError}
                    {:else}
                      Not reported yet
                    {/if}
                  </TableCell>
                </TableRow>
              {/each}
            </TableBody>
          </Table>
        {/if}
      </details>
      <details>
        <summary class="cursor-pointer">Statements</summary>
        {#if billing.statements.length === 0}
          <p>No statements.</p>
        {:else}
          <Table striped spacing="small">
            <TableHeader>
              <TableHeading>Period end</TableHeading>
              <TableHeading>Total</TableHeading>
              <TableHeading>Status</TableHeading>
            </TableHeader>
            <TableBody>
              {#each billing.statements as statement (statement.providerInvoiceId)}
                <TableRow>
                  <TableCell>{formatUtcDate(statement.periodEnd)}</TableCell>
                  <TableCell>{formatMoney(statement.total, statement.currency)}</TableCell>
                  <TableCell>{statement.status}</TableCell>
                </TableRow>
              {/each}
            </TableBody>
          </Table>
        {/if}
      </details>
      <details>
        <summary class="cursor-pointer">Status history</summary>
        {#if billing.statusChanges.length === 0}
          <p>No status changes recorded.</p>
        {:else}
          <Table striped spacing="small">
            <TableHeader>
              <TableHeading>Changed</TableHeading>
              <TableHeading>Status</TableHeading>
              <TableHeading>Reason</TableHeading>
            </TableHeader>
            <TableBody>
              {#each billing.statusChanges as change (change.id)}
                <TableRow>
                  <TableCell>{formatUtcDateTime(change.changedAt)}</TableCell>
                  <TableCell>{change.toStatus}</TableCell>
                  <TableCell>{change.reason}</TableCell>
                </TableRow>
              {/each}
            </TableBody>
          </Table>
        {/if}
      </details>
      <details>
        <summary class="cursor-pointer">Provider events</summary>
        {#if billing.providerEvents.length === 0}
          <p>No provider events linked to this customer.</p>
        {:else}
          <Table striped spacing="small">
            <TableHeader>
              <TableHeading>Occurred</TableHeading>
              <TableHeading>Type</TableHeading>
            </TableHeader>
            <TableBody>
              {#each billing.providerEvents as event (event.providerEventId)}
                <TableRow>
                  <TableCell>{formatUtcDateTime(event.occurredAt)}</TableCell>
                  <TableCell>{event.type}</TableCell>
                </TableRow>
              {/each}
            </TableBody>
          </Table>
        {/if}
      </details>
    </div>
  {/if}
</UserSection>
