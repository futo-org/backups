<script lang="ts">
  import { formatMegabytes, formatPrice } from "./format";
  import {
    DEFAULT_ESTIMATE,
    ESTIMATE_PRESETS,
    ESTIMATE_SIZES,
    monthlyCost,
    type PublicPrice,
  } from "./pricing";
  import { t } from "svelte-i18n-lingui";

  type Props = { price: PublicPrice };

  const { price }: Props = $props();

  let index = $state(ESTIMATE_SIZES.indexOf(DEFAULT_ESTIMATE));
  const megabytes = $derived(ESTIMATE_SIZES[index]);
  const cost = $derived(
    formatPrice(monthlyCost(price, megabytes), price.currency),
  );
</script>

<div class="flex flex-col gap-5">
  <div class="flex items-end justify-between gap-4">
    <div class="flex flex-col">
      <span class="text-sm text-gray-500 dark:text-gray-400"
        >{$t`If you store`}</span
      >
      <span class="text-3xl font-semibold tabular-nums"
        >{formatMegabytes(megabytes)}</span
      >
    </div>
    <div class="flex flex-col items-end">
      <span class="text-sm text-gray-500 dark:text-gray-400">{$t`You pay`}</span
      >
      <span class="text-3xl font-semibold text-primary tabular-nums"
        >{cost}<span
          class="ml-1 text-base font-normal text-gray-500 dark:text-gray-400"
        >
          {$t`a month`}</span
        ></span
      >
    </div>
  </div>
  <input
    type="range"
    min="0"
    max={ESTIMATE_SIZES.length - 1}
    bind:value={index}
    aria-label={$t`How much you store`}
    aria-valuetext={formatMegabytes(megabytes)}
    class="w-full accent-primary"
  />
  <div class="flex flex-wrap gap-2">
    {#each ESTIMATE_PRESETS as preset (preset)}
      <button
        type="button"
        aria-pressed={megabytes === preset}
        onclick={() => (index = ESTIMATE_SIZES.indexOf(preset))}
        class={[
          "rounded-full border px-3 py-1 text-sm tabular-nums transition-colors",
          megabytes === preset
            ? "border-primary bg-primary text-white dark:text-black"
            : "border-gray-200 bg-white hover:border-primary dark:border-gray-700 dark:bg-transparent",
        ]}>{formatMegabytes(preset)}</button
      >
    {/each}
  </div>
</div>
