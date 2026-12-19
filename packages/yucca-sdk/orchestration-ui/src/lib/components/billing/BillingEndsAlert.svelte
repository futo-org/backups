<script lang="ts">
  import type { BillingDto } from "$lib/fetch-client";
  import { isStorageCovered } from "$lib/utils/billing";
  import { formatDate } from "$lib/utils/format";
  import { Alert, Text } from "@immich/ui";
  import { plural, t } from "svelte-i18n-lingui";

  type Props = {
    billing: BillingDto;
  };

  const { billing }: Props = $props();

  const isEntitled = $derived(isStorageCovered(billing));
  const grant = $derived(billing.subscriptionEntitlement);
  const basePriceApplies = $derived(
    !billing.payer &&
      !isEntitled &&
      grant?.active &&
      grant.keepMinimum &&
      (grant.minimumWaivedGigabytes === undefined ||
        (billing.billableBytes ?? 0) >
          grant.minimumWaivedGigabytes * 1_000_000_000),
  );
</script>

{#if billing.cancelAt}
  <Alert
    color={basePriceApplies || (billing.activeBackups > 0 && !isEntitled)
      ? "warning"
      : "info"}
    title={$t`Your subscription ends on ${formatDate(billing.cancelAt)} (UTC).`}
  >
    {#if basePriceApplies}
      <Text
        >{$t`At your current usage, the base price still applies until your subscription ends.`}</Text
      >
    {:else if billing.activeBackups > 0 && !isEntitled && (!grant?.active || grant.overQuota)}
      <Text
        >{$plural(billing.activeBackups, {
          one: "You are still being charged for # active backup, delete it to avoid extra charges.",
          other:
            "You are still being charged for # active backups, delete them to avoid extra charges.",
        })}</Text
      >
    {/if}
    {#if billing.required && !billing.payer && !isEntitled}
      <Text>{$t`Backups and restores stop when your subscription ends.`}</Text>
    {/if}
  </Alert>
{/if}
