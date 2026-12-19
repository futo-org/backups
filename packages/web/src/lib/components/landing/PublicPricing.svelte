<script lang="ts">
  import PriceEstimator from "./PriceEstimator.svelte";
  import { formatMegabytes, formatPrice } from "./format";
  import { minimumMonthlyCost, toPublicPrice } from "./pricing";
  import type { BillingPricingDto } from "@futo-org/backups-api-client";
  import {
    formatDate,
    formatUnitPrice,
  } from "@futo-org/backups-orchestrator-ui";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    pricing: BillingPricingDto | null;
    showLabel?: boolean;
  };

  const { pricing, showLabel = true }: Props = $props();

  const price = $derived(toPublicPrice(pricing));
</script>

<div
  class="overflow-hidden rounded-3xl bg-primary-50 dark:bg-gray-900"
  data-testid="public-pricing"
>
  {#if price}
    <div class="grid grid-cols-[minmax(0,1fr)] md:grid-cols-2">
      <div class="flex flex-col gap-4 p-8 sm:p-12">
        {#if showLabel}
          <span
            class="text-sm font-semibold tracking-wider text-primary-700 uppercase dark:text-primary"
            >{$t`Pricing`}</span
          >
        {/if}
        <p class="text-4xl font-bold tracking-tight sm:text-5xl">
          {#if price.includedMegabytes > 0}
            {formatPrice(minimumMonthlyCost(price), price.currency)}<span
              class="ml-1.5 text-xl font-medium text-gray-500"
              >{$t`a month`}</span
            >
          {:else}
            {formatUnitPrice(price.pricePerTerabyteMonth, price.currency)}<span
              class="ml-1.5 text-xl font-medium text-gray-500"
              >{$t`per TB a month`}</span
            >
          {/if}
        </p>
        <dl
          class="flex flex-col divide-y divide-primary-200/70 border-y border-primary-200/70 dark:divide-gray-800 dark:border-gray-800"
        >
          {#if price.includedMegabytes > 0}
            <div class="flex justify-between gap-4 py-3">
              <dt class="text-gray-600 dark:text-gray-400">
                {$t`Storage included`}
              </dt>
              <dd class="font-semibold">
                {formatMegabytes(price.includedMegabytes)}
              </dd>
            </div>
          {/if}
          <div class="flex justify-between gap-4 py-3">
            <dt class="text-gray-600 dark:text-gray-400">
              {$t`Each extra TB`}
            </dt>
            <dd class="font-semibold">
              {formatUnitPrice(price.pricePerTerabyteMonth, price.currency)}
            </dd>
          </div>
          <div class="flex justify-between gap-4 py-3">
            <dt class="text-gray-600 dark:text-gray-400">{$t`We count`}</dt>
            <dd class="font-semibold">{$t`every megabyte`}</dd>
          </div>
        </dl>
        {#if price.startsAt}
          <p class="text-sm text-gray-600 dark:text-gray-400">
            {$t`Free during the beta. We start to charge on ${formatDate(price.startsAt)} (UTC).`}
          </p>
        {/if}
      </div>
      <div
        class="m-2 flex flex-col justify-center rounded-2xl bg-white p-8 sm:p-10 md:m-3 dark:bg-gray-950"
      >
        <PriceEstimator {price} />
      </div>
    </div>
  {:else}
    <p class="p-8 sm:p-12">
      {$t`We cannot show prices right now. Try again in a few minutes.`}
    </p>
  {/if}
</div>
