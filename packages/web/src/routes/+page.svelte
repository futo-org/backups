<script lang="ts">
  import PlatformLinks from "$lib/components/landing/PlatformLinks.svelte";
  import PublicFaq from "$lib/components/landing/PublicFaq.svelte";
  import PublicFooter from "$lib/components/landing/PublicFooter.svelte";
  import PublicHeader from "$lib/components/landing/PublicHeader.svelte";
  import PublicPricing from "$lib/components/landing/PublicPricing.svelte";
  import { formatMegabytes, formatPrice } from "$lib/components/landing/format";
  import { monthlyCost, toPublicPrice } from "$lib/components/landing/pricing";
  import { MEGABYTES_PER_TERABYTE } from "$lib/constants";
  import {
    AnnouncementAlerts,
    formatUnitPrice,
  } from "@futo-org/backups-orchestrator-ui";
  import { defaults } from "@futo-org/backups-api-client";
  import { Icon } from "@immich/ui";
  import {
    mdiArrowRight,
    mdiEyeOffOutline,
    mdiHistory,
    mdiShieldLockOutline,
  } from "@mdi/js";
  import { t } from "svelte-i18n-lingui";

  const { data } = $props();

  const price = $derived(toPublicPrice(data.pricing));
  const example = 1.2 * MEGABYTES_PER_TERABYTE;

  const points = $derived([
    {
      icon: mdiShieldLockOutline,
      title: $t`Locked on your computer`,
      body: $t`Your computer encrypts your files with AES-256. Only your recovery key can open them.`,
    },
    {
      icon: mdiHistory,
      title: $t`Go back in time`,
      body: $t`Backups run on a schedule. We keep each version for 60 days by default. You can restore any of them.`,
    },
    {
      icon: mdiEyeOffOutline,
      title: $t`We cannot read your files`,
      body: $t`We store only encrypted data. We cannot look inside it. So we cannot use it or sell it.`,
    },
  ]);

  const questions = $derived([
    {
      question: $t`Can FUTO see my files?`,
      answer: $t`No. Your computer encrypts your files and folder names with AES-256 before it sends them. FUTO stores only the encrypted data. FUTO never has your key.`,
    },
    {
      question: $t`What if I lose my recovery key?`,
      answer: $t`Then nobody can open your backups. FUTO does not have a copy of the key. Keep it in a safe place when you set up.`,
    },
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
  ]);
</script>

<svelte:head><title>FUTO Backups</title></svelte:head>

<div class="flex min-h-screen flex-col">
  <PublicHeader />

  <main class="flex-1">
    <div class="mx-auto max-w-5xl px-6">
      <AnnouncementAlerts />
    </div>

    <section
      class="mx-auto flex max-w-4xl flex-col items-center px-6 pt-16 pb-16 text-center sm:pt-24"
    >
      <h1
        class="text-5xl leading-[1.02] font-bold tracking-tight text-balance sm:text-7xl"
      >
        {$t`Your backups.`}<br /><span class="text-primary"
          >{$t`Your key.`}</span
        >
      </h1>
      <p
        class="mt-6 max-w-2xl text-lg text-balance text-gray-600 sm:text-xl dark:text-gray-300"
      >
        {$t`Back up Immich, Mac, Windows, Docker and Linux to FUTO. Your computer locks your files before they leave it. We store them. Only you can open them.`}
      </p>
      <div
        class="mt-10 flex w-full flex-col items-center justify-center gap-3 sm:w-auto sm:flex-row"
      >
        <a
          href={defaults.baseUrl + "api/auth/oidc/login"}
          class="inline-flex w-full items-center justify-center gap-2 rounded-full bg-gray-900 px-7 py-3.5 font-semibold text-white hover:bg-gray-700 sm:w-auto dark:bg-white dark:text-gray-900 dark:hover:bg-gray-200"
        >
          {$t`Create an account`}<Icon icon={mdiArrowRight} size="18" />
        </a>
        <a
          href="#pricing"
          class="inline-flex w-full items-center justify-center rounded-full px-7 py-3.5 font-semibold text-gray-700 hover:bg-gray-100 sm:w-auto dark:text-gray-200 dark:hover:bg-gray-900"
        >
          {#if price}
            {$t`From ${formatPrice(price.includedCharge ?? 0, price.currency)} a month`}
          {:else}
            {$t`See prices`}
          {/if}
        </a>
      </div>
      <div class="mt-16">
        <PlatformLinks />
      </div>
    </section>

    <section id="pricing" class="mx-auto max-w-5xl scroll-mt-6 px-4 sm:px-6">
      <PublicPricing pricing={data.pricing} />
    </section>

    <section class="mx-auto grid max-w-5xl gap-10 px-6 py-24 md:grid-cols-3">
      {#each points as point (point.title)}
        <div class="flex flex-col gap-3">
          <Icon icon={point.icon} size="28" class="text-primary" />
          <h2 class="text-lg font-semibold">{point.title}</h2>
          <p class="text-gray-600 dark:text-gray-400">{point.body}</p>
        </div>
      {/each}
    </section>

    <section class="mx-auto max-w-3xl px-6 pb-24">
      <h2 class="mb-6 text-3xl font-bold tracking-tight">{$t`Questions`}</h2>
      <PublicFaq {questions} />
    </section>
  </main>

  <PublicFooter />
</div>
