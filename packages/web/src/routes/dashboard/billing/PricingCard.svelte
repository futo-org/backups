<script lang="ts">
  import {
    BYTES_PER_MEGABYTE,
    MEGABYTES_PER_GIGABYTE,
    MEGABYTES_PER_TERABYTE,
  } from "$lib/constants";
  import { formatBytes, formatMoney, formatUnitPrice } from "$lib/utils/format";
  import {
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    Stack,
    Text,
  } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    pricePerTerabyteMonth: string;
    currency: string;
    minimumMegabyteMonths: number;
    minimumMegabyteMonthsCharge: number | null;
    billableBytes: number;
  };

  const {
    pricePerTerabyteMonth,
    currency,
    minimumMegabyteMonths,
    minimumMegabyteMonthsCharge,
    billableBytes,
  }: Props = $props();

  const pricePerMegabyte = $derived(
    Number(pricePerTerabyteMonth) / MEGABYTES_PER_TERABYTE,
  );

  // Mirrors yucca-api's chargedMegabyteMonths and amountForMegabyteMonths, so
  // the estimate rounds exactly like the bill.
  const costOf = (megabytes: number) => {
    const billed = Math.max(megabytes, minimumMegabyteMonths);
    const charged =
      minimumMegabyteMonthsCharge === null || !(pricePerMegabyte > 0)
        ? billed
        : billed -
          minimumMegabyteMonths +
          Math.round(minimumMegabyteMonthsCharge / pricePerMegabyte);

    return Math.round(charged * pricePerMegabyte);
  };

  const minimumPrice = $derived(costOf(minimumMegabyteMonths));

  const sizes = [
    1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 20_000,
    50_000, 100_000,
  ].map((gigabytes) => gigabytes * MEGABYTES_PER_GIGABYTE);

  let sizeIndex = $state(0);

  const size = $derived(sizes[sizeIndex]);
  const currentMegabytes = $derived(billableBytes / BYTES_PER_MEGABYTE);

  const formatMegabytes = (megabytes: number) =>
    formatBytes(megabytes * BYTES_PER_MEGABYTE, 2);
</script>

<Card class="h-full">
  <CardHeader>
    <CardTitle>{$t`Pricing`}</CardTitle>
  </CardHeader>
  <CardBody>
    <Stack gap={6}>
      <Stack gap={2}>
        {#if minimumMegabyteMonths > 0}
          <Text fontWeight="bold" class="text-3xl"
            >{$t`${formatMoney(minimumPrice, currency)} for ${formatMegabytes(minimumMegabyteMonths)} included`}</Text
          >
          <Text
            >{$t`${formatUnitPrice(pricePerTerabyteMonth, currency)} per TB after that`}</Text
          >
        {:else}
          <Text fontWeight="bold" class="text-3xl"
            >{$t`${formatUnitPrice(pricePerTerabyteMonth, currency)} per TB`}</Text
          >
        {/if}
        <Text color="muted">{$t`Billed monthly, per MB`}</Text>
      </Stack>
      {#if billableBytes > 0}
        <Stack gap={1}>
          <Text size="small" color="muted"
            >{$t`For the ${formatMegabytes(currentMegabytes)} you store now`}</Text
          >
          <Text fontWeight="bold" class="text-xl"
            >{$t`Estimated ${formatMoney(costOf(currentMegabytes), currency)} per month`}</Text
          >
        </Stack>
      {/if}
      <Stack gap={2}>
        <div class="flex items-baseline justify-between">
          <label for="estimated-size"
            ><Text size="small" color="muted">{$t`Estimated size`}</Text></label
          >
          <Text fontWeight="bold">{formatMegabytes(size)}</Text>
        </div>
        <input
          id="estimated-size"
          type="range"
          min="0"
          max={sizes.length - 1}
          step="1"
          bind:value={sizeIndex}
          aria-valuetext={formatMegabytes(size)}
          class="w-full accent-primary"
        />
        <div class="flex items-baseline justify-between">
          <Text size="small" color="muted">{$t`Estimated cost`}</Text>
          <Text fontWeight="bold"
            >{$t`${formatMoney(costOf(size), currency)} per month`}</Text
          >
        </div>
      </Stack>
    </Stack>
  </CardBody>
</Card>
