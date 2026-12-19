<script lang="ts">
  import FutoBackupsLogo from "$lib/components/FutoBackupsLogo.svelte";
  import { defaults } from "@futo-org/backups-api-client";
  import { t } from "svelte-i18n-lingui";
</script>

<header
  class="mx-auto flex h-20 w-full max-w-5xl items-center justify-between gap-4 px-6"
>
  <a href="/" aria-label="FUTO Backups" class="shrink-0"
    ><FutoBackupsLogo class="h-7 sm:h-8" /></a
  >
  <nav class="flex items-center gap-5 text-sm font-medium">
    <a href="/pricing" class="hover:text-primary">{$t`Pricing`}</a>
    <a href="https://docs.futo.cloud" class="hidden hover:text-primary sm:block"
      >{$t`Docs`}</a
    >
    <a
      href={defaults.baseUrl + "api/auth/oidc/login"}
      class="rounded-full border border-gray-300 px-4 py-2 whitespace-nowrap hover:border-gray-900 dark:border-gray-700 dark:hover:border-gray-300"
      >{$t`Log in`}</a
    >
  </nav>
</header>
