<script lang="ts">
  import PricingCard from "$lib/components/PricingCard.svelte";
  import type { BillingPricingDto } from "@futo-org/backups-api-client";
  import { formatDate } from "@futo-org/backups-orchestrator-ui";
  import { Card, CardBody, Text } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    pricing: BillingPricingDto | null;
  };

  const { pricing }: Props = $props();

  const startsAt = $derived(
    pricing?.startsAt && new Date(pricing.startsAt) > new Date()
      ? formatDate(pricing.startsAt)
      : null,
  );
</script>

<div class="flex flex-col gap-2">
  {#if pricing?.pricePerTerabyteMonth && pricing.currency}
    <PricingCard
      pricePerTerabyteMonth={pricing.pricePerTerabyteMonth}
      currency={pricing.currency}
      minimumMegabyteMonths={pricing.minimumMegabyteMonths}
      minimumMegabyteMonthsCharge={pricing.minimumMegabyteMonthsCharge}
    />
    {#if startsAt}
      <Text size="small" color="muted"
        >{$t`Free during the beta. Billing starts on ${startsAt} (UTC).`}</Text
      >
    {/if}
  {:else}
    <Card>
      <CardBody>
        <Text
          >{$t`Pricing is not available right now. Try again in a few minutes.`}</Text
        >
      </CardBody>
    </Card>
  {/if}
</div>
