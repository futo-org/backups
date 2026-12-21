<script lang="ts">
  import {
    MEGABYTES_PER_GIGABYTE,
    MEGABYTES_PER_TERABYTE,
  } from "$lib/constants";
  import { formatBytes } from "$lib/utils/format";
  import {
    BYTES_PER_MEGABYTE,
    formatMoney,
    formatUnitPrice,
  } from "@futo-org/backups-orchestrator-ui";
  import {
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    Field,
    HelperText,
    Input,
    Select,
    Stack,
    Text,
  } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    pricePerTerabyteMonth: string;
    currency: string;
    minimumMegabyteMonths: number;
    minimumMegabyteMonthsCharge: number | null;
    billableBytes?: number;
    hasCredits?: boolean;
    freeGigabytes?: number;
    keepMinimum?: boolean;
    minimumWaivedGigabytes?: number;
  };

  const {
    pricePerTerabyteMonth,
    currency,
    minimumMegabyteMonths,
    minimumMegabyteMonthsCharge,
    billableBytes = 0,
    hasCredits = false,
    freeGigabytes = 0,
    keepMinimum = false,
    minimumWaivedGigabytes = 0,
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

  const estimatedCost = (megabytes: number) => {
    const waived = keepMinimum ? minimumWaivedGigabytes : freeGigabytes;
    if (waived > 0 && megabytes <= waived * MEGABYTES_PER_GIGABYTE) {
      return 0;
    }
    return costOf(
      Math.max(0, megabytes - freeGigabytes * MEGABYTES_PER_GIGABYTE),
    );
  };

  const minimumPrice = $derived(costOf(minimumMegabyteMonths));
  const includedMegabytes = $derived(
    minimumMegabyteMonths +
      (keepMinimum ? freeGigabytes * MEGABYTES_PER_GIGABYTE : 0),
  );

  const steps = (from: number, to: number, step: number) =>
    Array.from(
      { length: Math.round((to - from) / step) + 1 },
      (_, index) => from + index * step,
    );

  const sizes = [
    ...[1, ...steps(100, 900, 100)].map(
      (gigabytes) => gigabytes * MEGABYTES_PER_GIGABYTE,
    ),
    ...[
      ...steps(1, 1.75, 0.25),
      ...steps(2, 4.5, 0.5),
      ...steps(5, 100, 1),
    ].map((terabytes) => terabytes * MEGABYTES_PER_TERABYTE),
  ];

  type Unit = "GB" | "TB";

  const megabytesPer: Record<Unit, number> = {
    GB: MEGABYTES_PER_GIGABYTE,
    TB: MEGABYTES_PER_TERABYTE,
  };

  let amount = $state("1");
  let unit = $state<Unit>("GB");

  const typedAmount = $derived(
    amount.trim() === "" ? Number.NaN : Number(amount.replace(",", ".")),
  );
  const isAmountValid = $derived(
    Number.isFinite(typedAmount) && typedAmount >= 0,
  );
  const size = $derived(isAmountValid ? typedAmount * megabytesPer[unit] : 0);

  const sizeIndex = $derived(
    sizes.reduce(
      (nearest, stop, index) =>
        Math.abs(stop - size) < Math.abs(sizes[nearest] - size)
          ? index
          : nearest,
      0,
    ),
  );

  const selectSize = (index: number) => {
    const megabytes = sizes[index];
    unit = megabytes >= MEGABYTES_PER_TERABYTE ? "TB" : "GB";
    amount = String(megabytes / megabytesPer[unit]);
  };

  const currentMegabytes = $derived(billableBytes / BYTES_PER_MEGABYTE);

  const formatMegabytes = (megabytes: number) =>
    formatBytes(megabytes * BYTES_PER_MEGABYTE, 2);
</script>

<Card class="h-full">
  <CardHeader>
    <CardTitle
      >{hasCredits
        ? $t`Subscription prices before credits`
        : $t`Pricing`}</CardTitle
    >
  </CardHeader>
  <CardBody>
    <Stack gap={6}>
      <Stack gap={2}>
        {#if freeGigabytes === Infinity}
          <Text fontWeight="bold" class="text-3xl"
            >{$t`${formatMoney(keepMinimum ? minimumPrice : 0, currency)} for unlimited storage`}</Text
          >
        {:else if freeGigabytes > 0 && !keepMinimum}
          <Text fontWeight="bold" class="text-3xl"
            >{$t`First ${formatMegabytes(freeGigabytes * MEGABYTES_PER_GIGABYTE)} free`}</Text
          >
          {#if minimumMegabyteMonths > 0}
            <Text
              >{$t`${formatMoney(minimumPrice, currency)} for the next ${formatMegabytes(minimumMegabyteMonths)}`}</Text
            >
          {/if}
          <Text
            >{$t`${formatUnitPrice(pricePerTerabyteMonth, currency)} per TB after that`}</Text
          >
        {:else if includedMegabytes > 0}
          <Text fontWeight="bold" class="text-3xl"
            >{$t`${formatMoney(minimumPrice, currency)} for ${formatMegabytes(includedMegabytes)} included`}</Text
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
            >{$t`Estimated ${formatMoney(estimatedCost(currentMegabytes), currency)} per month`}</Text
          >
        </Stack>
      {/if}
      <Stack gap={2}>
        <label id="estimated-size-label" for="estimated-size"
          ><Text size="small" color="muted">{$t`Estimated size`}</Text></label
        >
        <div class="flex items-start gap-2">
          <Field invalid={!isAmountValid} class="min-w-0 flex-1">
            <Input
              id="estimated-size"
              bind:value={amount}
              inputmode="decimal"
            />
            {#if !isAmountValid}
              <HelperText color="danger"
                >{$t`Enter a size of 0 or more, like 1.5`}</HelperText
              >
            {/if}
          </Field>
          <Select
            options={["GB", "TB"]}
            bind:value={unit}
            placeholder={$t`Unit`}
            class="w-24 shrink-0"
          />
        </div>
        <input
          type="range"
          min="0"
          max={sizes.length - 1}
          step="1"
          value={sizeIndex}
          oninput={(event) => selectSize(Number(event.currentTarget.value))}
          aria-labelledby="estimated-size-label"
          aria-valuetext={formatMegabytes(sizes[sizeIndex])}
          class="w-full accent-primary"
        />
        {#if isAmountValid}
          <div class="flex items-baseline justify-between">
            <Text size="small" color="muted">{$t`Estimated cost`}</Text>
            <Text fontWeight="bold"
              >{$t`${formatMoney(estimatedCost(size), currency)} per month`}</Text
            >
          </div>
        {/if}
      </Stack>
    </Stack>
  </CardBody>
</Card>
