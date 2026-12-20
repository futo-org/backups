<script lang="ts">
  import { page } from "$app/state";
  import {
    AppShell,
    AppShellHeader,
    AppShellSidebar,
    Avatar,
    Badge,
    Heading,
    HStack,
    IconButton,
    menuManager,
    NavbarItem,
    ThemeSwitcher,
  } from "@immich/ui";
  import {
    mdiAccountGroup,
    mdiBackupRestore,
    mdiBellOutline,
    mdiConnection,
    mdiCreditCardOutline,
    mdiDevices,
    mdiKeyVariant,
    mdiLogout,
    mdiMenu,
    mdiShieldAccountOutline,
    mdiViewDashboard,
  } from "@mdi/js";
  import {
    AnnouncementAlerts,
    SkipLink,
  } from "@futo-org/backups-orchestrator-ui";
  import { t } from "svelte-i18n-lingui";
  import { defaults } from "@futo-org/backups-api-client";
  import { sidebarStore } from "$lib/stores/sidebar.svelte";
  import { beforeNavigate } from "$app/navigation";
  import FutoBackupsLogo from "$lib/components/FutoBackupsLogo.svelte";
  import { getAccountUrl, getClerkPublishableKey } from "$lib/constants";
  import { openClerkProfile, signOutOfClerk } from "$lib/utils/clerk";

  const { data, children } = $props();
  const accountUrl = getAccountUrl();
  const logoutUrl = defaults.baseUrl + "api/auth/logout";

  const openAccount = async () => {
    const publishableKey = getClerkPublishableKey();
    if (publishableKey && (await openClerkProfile(publishableKey))) {
      return;
    }
    globalThis.location.assign(accountUrl);
  };

  const logout = async () => {
    const publishableKey = getClerkPublishableKey();
    if (publishableKey) {
      await signOutOfClerk(publishableKey);
    }
    globalThis.location.assign(logoutUrl);
  };

  let accountMenuOpen = $state(false);

  const openAccountMenu = async (event: Event) => {
    accountMenuOpen = true;
    try {
      await menuManager.show({
        target: event.currentTarget as HTMLElement,
        position: "bottom-left",
        items: [
          {
            title: $t`Manage account`,
            icon: mdiShieldAccountOutline,
            onAction: openAccount,
          },
          { title: $t`Logout`, icon: mdiLogout, onAction: logout },
        ],
      });
    } finally {
      accountMenuOpen = false;
    }
  };

  beforeNavigate(() => sidebarStore.reset());
</script>

<AppShell>
  <AppShellHeader>
    <SkipLink target="main-content" />

    <div class="flex w-full h-full items-center justify-between p-4">
      <HStack>
        <IconButton
          icon={mdiMenu}
          aria-label={$t`Toggle navigation`}
          aria-expanded={sidebarStore.isOpen}
          aria-controls="dashboard-nav"
          variant="ghost"
          color="secondary"
          shape="round"
          class="md:hidden"
          onclick={() => sidebarStore.toggle()}
        />
        <Heading size="tiny" tag="h2"><FutoBackupsLogo /></Heading>
        <Badge size="small" color="warning" class="hidden sm:inline-flex"
          >{$t`Beta`}</Badge
        >
      </HStack>
      <HStack>
        <ThemeSwitcher
          color="secondary"
          translations={{ dark_theme: $t`Toggle dark theme` }}
        />
        <button
          type="button"
          class="rounded-full"
          aria-haspopup="menu"
          aria-expanded={accountMenuOpen}
          aria-label={data.user!.name}
          onclick={openAccountMenu}
        >
          <Avatar name={data.user!.name} />
        </button>
      </HStack>
    </div>
  </AppShellHeader>

  <AppShellSidebar bind:open={sidebarStore.isOpen}>
    <nav
      id="dashboard-nav"
      class="pt-4 pr-2"
      aria-label={$t`Main`}
      inert={!sidebarStore.isOpen}
    >
      <NavbarItem
        title="Overview"
        href="/dashboard"
        icon={mdiViewDashboard}
        active={page.url.pathname === "/dashboard"}
      />
      <NavbarItem
        title="Backups"
        href="/dashboard/backups"
        icon={mdiBackupRestore}
        active={page.url.pathname === "/dashboard/backups"}
      />
      <NavbarItem
        title="Connections"
        href="/dashboard/connections"
        icon={mdiConnection}
        active={page.url.pathname === "/dashboard/connections"}
      />
      <NavbarItem
        title="Sessions"
        href="/dashboard/sessions"
        icon={mdiDevices}
        active={page.url.pathname === "/dashboard/sessions"}
      />
      <NavbarItem
        title="API tokens"
        href="/dashboard/api-tokens"
        icon={mdiKeyVariant}
        active={page.url.pathname === "/dashboard/api-tokens"}
      />
      <NavbarItem
        title="Notifications"
        href="/dashboard/notifications"
        icon={mdiBellOutline}
        active={page.url.pathname === "/dashboard/notifications"}
      />
      {#if data.showFamily}
        <NavbarItem
          title="Family"
          href="/dashboard/family"
          icon={mdiAccountGroup}
          active={page.url.pathname === "/dashboard/family"}
        />
      {/if}
      {#if data.showBilling}
        <NavbarItem
          title="Billing"
          href="/dashboard/billing"
          icon={mdiCreditCardOutline}
          active={page.url.pathname.startsWith("/dashboard/billing")}
        />
      {/if}
    </nav>
  </AppShellSidebar>

  <main id="main-content" tabindex="-1" class="p-4 outline-none">
    <AnnouncementAlerts class="mb-4" />
    {@render children()}
  </main>
</AppShell>
