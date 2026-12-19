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
</script>

{#if billing.cancelAt}
  <Alert
    color={billing.activeBackups > 0 && !isEntitled ? "warning" : "info"}
    title={$t`Your subscription ends on ${formatDate(billing.cancelAt)} (UTC).`}
  >
    {#if billing.activeBackups > 0 && !isEntitled && (!billing.subscriptionEntitlement?.active || billing.subscriptionEntitlement.overQuota)}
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
