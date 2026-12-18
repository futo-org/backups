<script lang="ts">
  import PublicHeader from "$lib/components/landing/PublicHeader.svelte";
  import PublicPricing from "$lib/components/landing/PublicPricing.svelte";
  import { Heading, Text } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  const { data } = $props();
</script>

<svelte:head><title>{$t`Pricing`} &middot; FUTO Backups</title></svelte:head>

<div class="flex min-h-screen flex-col">
  <PublicHeader />

  <main class="mx-auto flex w-full max-w-xl flex-col gap-6 p-4 pb-16">
    <Heading tag="h1" size="giant">{$t`Pricing`}</Heading>
    <Text
      >{$t`One price per terabyte, billed monthly by the megabyte. Estimate what your backups will cost below.`}</Text
    >
    <PublicPricing pricing={data.pricing} />
  </main>
</div>
