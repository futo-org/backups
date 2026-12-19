<script lang="ts">
  import FutoBackupsLogo from "$lib/components/FutoBackupsLogo.svelte";
  import { t } from "svelte-i18n-lingui";
</script>

<footer
  class="border-t border-gray-200 text-gray-500 dark:border-gray-800 dark:text-gray-400"
>
  <div
    class="mx-auto flex max-w-5xl flex-col gap-6 px-6 py-10 sm:flex-row sm:items-center sm:justify-between"
  >
    <div class="flex items-center gap-3">
      <FutoBackupsLogo class="h-6" />
      <span class="text-sm">© FUTO</span>
    </div>
    <nav class="flex flex-wrap gap-x-6 gap-y-2 text-sm">
      <a href="/pricing" class="hover:text-primary">{$t`Pricing`}</a>
      <a href="https://docs.futo.cloud" class="hover:text-primary">{$t`Docs`}</a
      >
      <a href="https://docs.futo.cloud/help/support" class="hover:text-primary"
        >{$t`Support`}</a
      >
      <a
        href="/hall-of-fame.txt"
        data-sveltekit-reload
        class="hover:text-primary">{$t`Hall of Fame`}</a
      >
      <a href="https://futo.org" class="hover:text-primary">futo.org</a>
    </nav>
  </div>
</footer>
