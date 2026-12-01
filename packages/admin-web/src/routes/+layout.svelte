<script lang="ts">
  import './layout.css';
  import { beforeNavigate, invalidateAll } from '$app/navigation';
  import { page } from '$app/state';
  import { navigation, isActive } from '$lib/navigation';
  import { sidebarStore } from '$lib/stores/sidebar.svelte';
  import { LOGOUT_URL } from '$lib/utils/auth';
  import {
    AppShell,
    AppShellHeader,
    AppShellSidebar,
    Avatar,
    Badge,
    Button,
    Heading,
    HStack,
    IconButton,
    NavbarGroup,
    NavbarItem,
    Text,
    ThemeSwitcher,
    TooltipProvider,
  } from '@immich/ui';
  import { mdiLogout, mdiMenu, mdiRefresh } from '@mdi/js';

  const { data, children } = $props();

  const displayName = $derived(data.auth?.name || data.auth?.email || data.auth?.sub || '');

  beforeNavigate(() => sidebarStore.reset());
</script>

<svelte:head>
  <title>FUTO Backups Admin</title>
</svelte:head>

<TooltipProvider>
  {#if data.auth}
    <AppShell>
      <AppShellHeader>
        <div class="flex h-full w-full items-center justify-between p-4">
          <HStack>
            <IconButton
              icon={mdiMenu}
              aria-label="Toggle navigation"
              aria-expanded={sidebarStore.isOpen}
              aria-controls="admin-nav"
              variant="ghost"
              color="secondary"
              shape="round"
              class="md:hidden"
              onclick={() => sidebarStore.toggle()}
            />
            <Heading size="tiny" tag="h1">FUTO Backups</Heading>
            <Badge size="small" color="danger">Admin</Badge>
          </HStack>
          <HStack>
            <ThemeSwitcher color="secondary" />
            <Avatar name={displayName} />
            <span class="hidden text-sm sm:inline">{displayName}</span>
            <IconButton
              href={LOGOUT_URL}
              icon={mdiLogout}
              aria-label="Log out"
              variant="ghost"
              color="secondary"
              shape="round"
              class="sm:hidden"
            />
            <Button href={LOGOUT_URL} variant="ghost" color="secondary" class="hidden sm:inline-flex">Log out</Button>
          </HStack>
        </div>
      </AppShellHeader>

      <AppShellSidebar bind:open={sidebarStore.isOpen}>
        <nav id="admin-nav" class="pt-4 pr-2" aria-label="Main" inert={!sidebarStore.isOpen}>
          {#each navigation as group (group.title)}
            <NavbarGroup title={group.title} />
            {#each group.items as item (item.href)}
              <NavbarItem
                title={item.title}
                href={item.href}
                icon={item.icon}
                active={isActive(page.url.pathname, item.href)}
              />
            {/each}
          {/each}
        </nav>
      </AppShellSidebar>

      <main id="main-content" tabindex="-1" class="mx-auto w-full max-w-7xl p-4 outline-none md:p-6">
        {@render children()}
      </main>
    </AppShell>
  {:else if data.authError}
    <div class="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
      <Heading size="small" tag="h1">Couldn't reach the admin API</Heading>
      <Text color="muted">{data.authError}</Text>
      <Button leadingIcon={mdiRefresh} onclick={() => invalidateAll()}>Retry</Button>
    </div>
  {/if}
</TooltipProvider>
