<script lang="ts">
  import PublicHeader from "$lib/components/landing/PublicHeader.svelte";
  import PublicPricing from "$lib/components/landing/PublicPricing.svelte";
  import { AnnouncementAlerts } from "@futo-org/backups-orchestrator-ui";
  import { defaults } from "@futo-org/backups-api-client";
  import { Button, Heading, HStack, Text } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  const { data } = $props();

  const ways = $derived([
    {
      title: $t`Immich`,
      description: $t`Back up your photo library and its database from the Immich admin settings.`,
      href: "https://docs.futo.cloud/getting-started/immich",
    },
    {
      title: $t`Standalone container`,
      description: $t`Back up any folders on any machine that runs Docker.`,
      href: "https://docs.futo.cloud/getting-started/standalone",
    },
    {
      title: $t`Mac`,
      description: $t`Back up the folders on your Mac from an app in the menu bar.`,
      href: "https://docs.futo.cloud/getting-started/mac",
    },
    {
      title: $t`Windows`,
      description: $t`Back up the folders on your PC from an app in the system tray.`,
      href: "https://docs.futo.cloud/getting-started/windows",
    },
  ]);
</script>

<svelte:head><title>FUTO Backups</title></svelte:head>

<div class="flex min-h-screen flex-col">
  <PublicHeader />

  <main class="mx-auto flex w-full max-w-5xl flex-col gap-16 p-4 pb-16">
    <AnnouncementAlerts />

    <section class="flex flex-col items-start gap-6 pt-8">
      <Heading tag="h1" size="giant" class="max-w-3xl"
        >{$t`Encrypted, off-site backups, hosted by FUTO`}</Heading
      >
      <Text size="large" class="max-w-2xl"
        >{$t`For your Immich library, your Mac, your Windows PC or any machine you run. Everything is encrypted on your machine before it is uploaded, with a key that never leaves you. We store your backups. We cannot read them.`}</Text
      >
      <HStack gap={2}>
        <Button size="large" href={defaults.baseUrl + "api/auth/oidc/login"}
          >{$t`Log in or sign up`}</Button
        >
        <Button
          size="large"
          variant="outline"
          href="https://docs.futo.cloud/getting-started/beta"
          >{$t`How to get started`}</Button
        >
      </HStack>
    </section>

    <section class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {#each ways as way (way.title)}
        <a
          href={way.href}
          class="flex flex-col gap-2 rounded-2xl border border-light-200 p-4 hover:bg-light-100"
        >
          <Text fontWeight="bold">{way.title}</Text>
          <Text size="small" color="muted">{way.description}</Text>
        </a>
      {/each}
    </section>

    <section class="grid items-start gap-8 md:grid-cols-2">
      <div class="flex flex-col gap-3">
        <Heading tag="h2" size="large">{$t`Pay for what you store`}</Heading>
        <Text
          >{$t`One price per terabyte, billed monthly by the megabyte. Use any mix of Immich, the container and the apps against the same account.`}</Text
        >
        <a class="text-primary underline" href="/pricing"
          >{$t`See pricing`}</a
        >
      </div>
      <PublicPricing pricing={data.pricing} />
    </section>
  </main>
</div>
