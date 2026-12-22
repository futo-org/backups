<script lang="ts">
  import { beforeNavigate } from '$app/navigation';
  import { page } from '$app/state';
  import { AnnouncementAlerts, configureYucca, OnboardingGate, YuccaContext } from '@futo-org/backups-orchestrator-ui';
  import {
    AppShell,
    AppShellHeader,
    AppShellSidebar,
    HStack,
    IconButton,
    NavbarItem,
    Text,
    ThemeSwitcher,
    toastManager,
  } from '@immich/ui';
  import { mdiMenu } from '@mdi/js';
  import { resolve } from '$app/paths';
  import { nav } from '$lib/nav';
  import { sidebarStore } from '$lib/sidebar.svelte';
  import { appVersion } from '$lib/version';
  import './layout.css';

  const { children, data } = $props();
  const navigation = $derived(data.devices ? nav : nav.filter((item) => item.id !== '/devices'));

  configureYucca({ api: 'orchestrator', host: 'standalone', language: 'en' });

  toastManager.setOptions({
    class: 'pointer-events-auto fixed top-0 right-0 flex flex-col items-end justify-end gap-2 p-4',
  });

  beforeNavigate(() => sidebarStore.reset());
</script>

<svelte:head><title>FUTO Backups</title></svelte:head>

<div class="bg-light text-dark min-h-dvh">
  <YuccaContext>
    <AppShell>
      <AppShellHeader>
        <div class="flex w-full items-center justify-between px-4 py-2">
          <HStack gap={2}>
            <IconButton
              icon={mdiMenu}
              aria-label="Toggle navigation"
              aria-expanded={sidebarStore.isOpen}
              aria-controls="standalone-nav"
              variant="ghost"
              color="secondary"
              shape="round"
              class="md:hidden"
              onclick={() => sidebarStore.toggle()}
            />
            <div class="flex items-baseline gap-2">
              <Text class="text-xl font-bold sm:text-2xl">FUTO Backups</Text>
              <Text size="small" color="muted">{appVersion}</Text>
            </div>
          </HStack>
          <ThemeSwitcher size="medium" color="secondary" />
        </div>
      </AppShellHeader>

      <AppShellSidebar bind:open={sidebarStore.isOpen}>
        <nav id="standalone-nav" class="pt-4 pr-2" aria-label="Main" inert={!sidebarStore.isOpen}>
          {#each navigation as item (item.id)}
            <NavbarItem
              href={resolve(item.id)}
              title={item.title}
              icon={item.icon}
              active={page.route.id === item.id}
            />
          {/each}
        </nav>
      </AppShellSidebar>

      {#if sidebarStore.isOpen}
        <button
          type="button"
          aria-label="Close navigation"
          tabindex="-1"
          class="fixed inset-0 z-20 bg-black/40 md:hidden"
          onclick={() => sidebarStore.toggle()}
        ></button>
      {/if}

      <main class="m-auto flex max-w-6xl flex-col gap-2 p-4">
        <AnnouncementAlerts />
        <OnboardingGate onExit={() => location.reload()}>
          {@render children()}
        </OnboardingGate>
      </main>
    </AppShell>
  </YuccaContext>
</div>
