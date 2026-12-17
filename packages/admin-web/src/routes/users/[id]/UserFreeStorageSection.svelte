<script lang="ts">
  import {
    getUserBillingEntitlements,
    type BillingEntitlementDto,
    type UserBillingEntitlementsDto,
  } from '$lib/api/fetch-client';
  import EntitlementGrantModal from '$lib/billing/EntitlementGrantModal.svelte';
  import { describeFreeStorage, entitlementStatus } from '$lib/billing/entitlement';
  import { confirmRevokeEntitlement } from '$lib/billing/revoke';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import { formatDateTime, formatRelative, formatUtcDate } from '$lib/utils/format';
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
  import { mdiGiftOutline } from '@mdi/js';
  import { onMount } from 'svelte';
  import UserSection from './UserSection.svelte';

  const { userId }: { userId: string } = $props();

  let data = $state<UserBillingEntitlementsDto>();
  let failed = $state(false);

  const load = async () => {
    failed = false;
    try {
      data = await getUserBillingEntitlements(userId);
    } catch (error) {
      failed = true;
      handleError(error, 'Failed to load free storage');
    }
  };

  const grant = async () => {
    if (await modalManager.show(EntitlementGrantModal, { userId })) {
      toastManager.success('Free storage granted');
      await load();
    }
  };

  const revoke = async (entitlement: BillingEntitlementDto) => {
    if (await confirmRevokeEntitlement(entitlement)) {
      await load();
    }
  };

  onMount(load);
</script>

<UserSection title="Free storage">
  {#snippet actions()}
    <Button size="small" variant="outline" leadingIcon={mdiGiftOutline} onclick={grant}>Grant free storage</Button>
  {/snippet}
  {#if !data}
    <EmptyState loading={!failed} {failed} onRetry={load} message="" />
  {:else}
    <div class="space-y-3">
      <p>
        {#if data.current}
          <Badge size="small" color="success">{describeFreeStorage(data.current.endsAt)}</Badge>
        {:else}
          None
        {/if}
      </p>
      {#if data.entitlements.length > 0}
        <Table striped spacing="small">
          <TableHeader>
            <TableHeading>Source</TableHeading>
            <TableHeading>Free until</TableHeading>
            <TableHeading>Status</TableHeading>
            <TableHeading>Created</TableHeading>
            <TableHeading class="w-20"><span class="sr-only">Actions</span></TableHeading>
          </TableHeader>
          <TableBody>
            {#each data.entitlements as entitlement (entitlement.id)}
              {@const status = entitlementStatus(entitlement)}
              <TableRow>
                <TableCell title={entitlement.reason}>
                  {entitlement.domain ? `@${entitlement.domain}` : 'This user'}
                </TableCell>
                <TableCell>{entitlement.endsAt ? formatUtcDate(entitlement.endsAt) : 'Forever'}</TableCell>
                <TableCell><Badge size="small" color={status.color}>{status.label}</Badge></TableCell>
                <TableCell title={formatDateTime(entitlement.createdAt)}>
                  {formatRelative(entitlement.createdAt)} by {entitlement.createdBy}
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
      {/if}
    </div>
  {/if}
</UserSection>
