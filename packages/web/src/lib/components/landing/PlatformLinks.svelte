<script lang="ts">
  import { Icon, immichLogo } from "@immich/ui";
  import {
    mdiApple,
    mdiConsole,
    mdiDocker,
    mdiMicrosoftWindows,
  } from "@mdi/js";
  import { t } from "svelte-i18n-lingui";

  const platforms = $derived([
    {
      title: $t`Immich`,
      href: "https://docs.futo.cloud/getting-started/immich",
      icon: null,
    },
    {
      title: $t`Docker`,
      href: "https://docs.futo.cloud/getting-started/standalone",
      icon: mdiDocker,
    },
    {
      title: $t`Mac`,
      href: "https://docs.futo.cloud/getting-started/mac",
      icon: mdiApple,
    },
    {
      title: $t`Windows`,
      href: "https://docs.futo.cloud/getting-started/windows",
      icon: mdiMicrosoftWindows,
    },
    {
      title: $t`Linux server`,
      href: "https://docs.futo.cloud/getting-started/linux-server",
      icon: mdiConsole,
    },
  ]);
</script>

<ul
  class="flex flex-wrap items-center justify-center gap-x-8 gap-y-4 text-gray-500 dark:text-gray-400"
>
  {#each platforms as platform (platform.href)}
    <li>
      <a
        href={platform.href}
        class="flex items-center gap-2 font-medium hover:text-gray-900 dark:hover:text-white"
      >
        {#if platform.icon}
          <Icon icon={platform.icon} size="22" />
        {:else}
          <img src={immichLogo} alt="" class="size-5" />
        {/if}
        {platform.title}
      </a>
    </li>
  {/each}
</ul>
