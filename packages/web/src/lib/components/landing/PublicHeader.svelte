<script lang="ts">
  import FutoBackupsLogo from "$lib/components/FutoBackupsLogo.svelte";
  import { defaults } from "@futo-org/backups-api-client";
  import { Button, HStack } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";
</script>

<header
  class="mx-auto flex w-full max-w-5xl items-center justify-between gap-2 p-4"
>
  <a href="/" aria-label="FUTO Backups" class="shrink-0"
    ><FutoBackupsLogo class="h-7 sm:h-10" /></a
  >
  <HStack gap={1} class="shrink-0">
    <Button href="/pricing" variant="ghost" color="secondary"
      >{$t`Pricing`}</Button
    >
    <Button
      href="https://docs.futo.cloud"
      variant="ghost"
      color="secondary"
      class="hidden sm:inline-flex"
      >{$t`Docs`}</Button
    >
    <Button href={defaults.baseUrl + "api/auth/oidc/login"} class="whitespace-nowrap"
      >{$t`Log in`}</Button
    >
  </HStack>
</header>
