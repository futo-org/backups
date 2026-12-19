<script lang="ts">
  import { invalidateAll } from "$app/navigation";
  import { CONNECTION_TYPES } from "$lib/components/connections/connection-types";
  import { handleError } from "$lib/utils/handle-error";
  import { describeUserAgent } from "$lib/utils/user-agent";
  import {
    RelativeTime,
    StackList,
    StackListItem,
  } from "@futo-org/backups-orchestrator-ui";
  import {
    revokeOtherWebSessions,
    revokeSession,
    type UserSessionDto,
  } from "@futo-org/backups-api-client";
  import {
    Badge,
    Button,
    Heading,
    Icon,
    Stack,
    Text,
    modalManager,
    toastManager,
    type ActionItem,
  } from "@immich/ui";
  import { mdiDevices, mdiHelpCircleOutline, mdiLogout, mdiWeb } from "@mdi/js";
  import { plural, t } from "svelte-i18n-lingui";

  const { data } = $props();

  const browsers = $derived(data.sessions.filter(({ kind }) => kind === "web"));
  const devices = $derived(
    data.sessions.filter(({ kind }) => kind === "device"),
  );
  const unknown = $derived(data.sessions.filter(({ kind }) => kind === null));
  const otherBrowsers = $derived(browsers.filter(({ current }) => !current));

  const connectionLabel = (type: string) =>
    CONNECTION_TYPES.find((meta) => meta.type === type)?.label ?? type;

  const browserName = (session: UserSessionDto) => {
    const agent = describeUserAgent(session.userAgent);
    if (!agent) {
      return null;
    }
    return agent.system
      ? $t`${agent.browser} on ${agent.system}`
      : agent.browser;
  };

  const sessionTitle = (session: UserSessionDto) =>
    session.connection?.name ??
    browserName(session) ??
    (session.kind === "web" ? $t`Unknown browser` : $t`Unknown device`);

  const confirmThen = async (
    dialog: { title: string; prompt: string; confirmText: string },
    action: () => Promise<unknown>,
    failure: string,
  ) => {
    const confirmed = await modalManager.showDialog({
      ...dialog,
      confirmColor: "danger",
    });
    if (!confirmed) {
      return;
    }
    try {
      await action();
      await invalidateAll();
    } catch (error) {
      handleError(error, failure);
    }
  };

  const signOutPrompt = (session: UserSessionDto) => {
    if (session.kind === "web") {
      return $t`That browser is signed out the next time it loads a page.`;
    }
    if (session.kind === "device") {
      return $t`The device can no longer get new access to your account. Storage access it already has keeps working until it expires, so a backup in progress may still finish. Its backups are kept, and it rejoins the same connection when you sign in on it again.`;
    }
    return $t`If this is a device that backs up, it can no longer get new access to your account, though storage access it already has keeps working until it expires. Its backups are kept, and you can sign in on it again.`;
  };

  const signOutAction = (session: UserSessionDto): ActionItem => ({
    title: $t`Sign out`,
    icon: mdiLogout,
    color: "danger",
    $if: () => !session.current,
    onAction: () =>
      confirmThen(
        {
          title: $t({
            message: 'Sign out "{name}"?',
            values: { name: sessionTitle(session) },
          }),
          prompt: signOutPrompt(session),
          confirmText: $t`Sign out`,
        },
        () => revokeSession(session.id),
        $t`Unable to sign out this session.`,
      ),
  });

  const signOutOtherBrowsers = () =>
    confirmThen(
      {
        title: $t`Sign out other browsers?`,
        prompt: $plural(otherBrowsers.length, {
          one: "# other browser is signed out. This browser and your backup devices stay signed in.",
          other:
            "# other browsers are signed out. This browser and your backup devices stay signed in.",
        }),
        confirmText: $t`Sign out`,
      },
      async () => {
        const { revoked } = await revokeOtherWebSessions();
        toastManager.success(
          $plural(revoked, {
            one: "Signed out # browser",
            other: "Signed out # browsers",
          }),
        );
      },
      $t`Unable to sign out the other browsers.`,
    );
</script>

{#snippet details(session: UserSessionDto)}
  {#if session.lastSeenAt}
    {$t`Active`}
    <RelativeTime time={session.lastSeenAt} />
  {:else if session.createdAt}
    {$t`Signed in`}
    <RelativeTime time={session.createdAt} />
  {:else}
    {$t`No recent activity`}
  {/if}
  {#if session.lastSeenIp}
    &middot; {session.lastSeenIp}
  {/if}
{/snippet}

{#snippet sessionItem(session: UserSessionDto, iconPath: string)}
  <StackListItem
    title={sessionTitle(session)}
    actions={[signOutAction(session)]}
  >
    {#snippet icon()}
      <Icon icon={iconPath} />
    {/snippet}

    {@render details(session)}

    {#snippet trailing()}
      {#if session.current}
        <Badge size="small" color="success">{$t`This browser`}</Badge>
      {:else if session.connection}
        <Badge size="small" color="primary"
          >{connectionLabel(session.connection.type)}</Badge
        >
      {/if}
    {/snippet}
  </StackListItem>
{/snippet}

<svelte:head><title>{$t`Sessions`} &middot; FUTO Backups</title></svelte:head>

<Stack gap={6}>
  <Stack gap={2}>
    <Heading tag="h1" size="medium">{$t`Sessions`}</Heading>
    <Text color="muted"
      >{$t`Browsers and devices signed in to your account. Sign out anything you don't recognize.`}</Text
    >
  </Stack>

  <StackList>
    {#snippet title()}
      {$t`Browsers`}
    {/snippet}

    {#snippet action()}
      {#if otherBrowsers.length > 0}
        <Button
          size="small"
          variant="ghost"
          color="danger"
          leadingIcon={mdiLogout}
          onclick={signOutOtherBrowsers}>{$t`Sign out other browsers`}</Button
        >
      {/if}
    {/snippet}

    {#each browsers as session (session.id)}
      {@render sessionItem(session, mdiWeb)}
    {/each}
  </StackList>

  {#if devices.length > 0}
    <StackList>
      {#snippet title()}
        {$t`Backup devices`}
      {/snippet}

      {#each devices as session (session.id)}
        {@render sessionItem(session, mdiDevices)}
      {/each}
    </StackList>
  {/if}

  {#if unknown.length > 0}
    <StackList>
      {#snippet title()}
        {$t`Older sign-ins`}
      {/snippet}

      {#each unknown as session (session.id)}
        {@render sessionItem(session, mdiHelpCircleOutline)}
      {/each}
    </StackList>
  {/if}
</Stack>
