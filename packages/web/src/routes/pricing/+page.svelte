<script lang="ts">
  import PublicFaq from "$lib/components/landing/PublicFaq.svelte";
  import PublicFooter from "$lib/components/landing/PublicFooter.svelte";
  import PublicHeader from "$lib/components/landing/PublicHeader.svelte";
  import PublicPricing from "$lib/components/landing/PublicPricing.svelte";
  import { formatMegabytes, formatPrice } from "$lib/components/landing/format";
  import { monthlyCost, toPublicPrice } from "$lib/components/landing/pricing";
  import { MEGABYTES_PER_TERABYTE } from "$lib/constants";
  import { formatUnitPrice } from "@futo-org/backups-orchestrator-ui";
  import { t } from "svelte-i18n-lingui";

  const { data } = $props();

  const price = $derived(toPublicPrice(data.pricing));
  const example = 1.2 * MEGABYTES_PER_TERABYTE;

  const questions = $derived([
    {
      question: $t`How do you work out my bill?`,
      answer: price
        ? $t`You pay ${formatPrice(price.includedCharge ?? 0, price.currency)} each month. That covers up to ${formatMegabytes(price.includedMegabytes)}. For each TB above that, you pay ${formatUnitPrice(price.pricePerTerabyteMonth, price.currency)}. We count every megabyte. For example, ${formatMegabytes(example)} costs ${formatPrice(monthlyCost(price, example), price.currency)} a month.`
        : $t`You pay for the storage you use. We count every megabyte.`,
    },
    {
      question: $t`Can I back up more than one computer?`,
      answer: $t`Yes. Connect Immich, Docker, Mac, Windows and Linux to one account. You get one bill for all of them.`,
    },
    {
      question: $t`Do I pay for each device?`,
      answer: $t`No. You pay only for the storage you use.`,
    },
  ]);
</script>

<svelte:head><title>{$t`Pricing`} &middot; FUTO Backups</title></svelte:head>

<div class="flex min-h-screen flex-col">
  <PublicHeader />

  <main class="flex-1">
    <section
      class="mx-auto flex max-w-3xl flex-col items-center px-6 pt-12 pb-12 text-center sm:pt-20"
    >
      <h1 class="text-5xl font-bold tracking-tight sm:text-6xl">
        {$t`Pricing`}
      </h1>
      <p
        class="mt-5 max-w-xl text-lg text-balance text-gray-600 dark:text-gray-300"
      >
        {$t`One price for all your backups. You pay for the storage you use.`}
      </p>
    </section>

    <section class="mx-auto max-w-5xl px-4 sm:px-6">
      <PublicPricing pricing={data.pricing} showLabel={false} />
    </section>

    <section class="mx-auto max-w-3xl px-6 py-24">
      <h2 class="mb-6 text-3xl font-bold tracking-tight">{$t`Questions`}</h2>
      <PublicFaq {questions} />
    </section>
  </main>

  <PublicFooter />
</div>
