<script lang="ts">
  import { invalidateAll } from "$app/navigation";
  import ApiTokenSecretModal from "$lib/components/api-tokens/ApiTokenSecretModal.svelte";
  import CreateApiTokenModal from "$lib/components/api-tokens/CreateApiTokenModal.svelte";
  import RenameApiTokenModal from "$lib/components/api-tokens/RenameApiTokenModal.svelte";
  import RotateApiTokenModal from "$lib/components/api-tokens/RotateApiTokenModal.svelte";
  import {
    API_TOKEN_RESOURCES,
    accessOf,
  } from "$lib/components/api-tokens/api-token-scopes";
  import { handleError } from "$lib/utils/handle-error";
  import {
    RelativeTime,
    StackList,
    StackListItem,
    formatShortDate,
  } from "@futo-org/backups-orchestrator-ui";
  import {
    revokeApiToken,
    type ApiTokenCreateResponseDto,
    type ApiTokenDto,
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
  import {
    mdiDeleteOutline,
    mdiKeyVariant,
    mdiPencilOutline,
    mdiPlus,
    mdiRefresh,
  } from "@mdi/js";
  import { t } from "svelte-i18n-lingui";

  const { data } = $props();

  const isExpired = (token: ApiTokenDto) =>
    token.expiresAt !== null && new Date(token.expiresAt) <= new Date();

  const scopeSummary = (token: ApiTokenDto) =>
    API_TOKEN_RESOURCES.flatMap(({ resource, title, levels }) => {
      const access = accessOf(token.scopes, resource);
      if (access === "none") {
        return [];
      }
      const level =
        access === "read"
          ? $t`read`
          : levels.length > 1
            ? $t`read and write`
            : $t`write`;
      return [`${$t(title)}: ${level}`];
    }).join(" · ");

  const showSecret = async (issued: ApiTokenCreateResponseDto | undefined) => {
    if (!issued) {
      return;
    }
    const secretShown = modalManager.show(ApiTokenSecretModal, {
      secret: issued.secret,
      scopes: issued.token.scopes,
    });
    try {
      await invalidateAll();
    } catch (error) {
      handleError(error, $t`Unable to refresh the API tokens.`);
    }
    await secretShown;
  };

  const create = async () =>
    showSecret(await modalManager.show(CreateApiTokenModal, {}));

  const renameAction = (token: ApiTokenDto): ActionItem => ({
    title: $t`Rename`,
    icon: mdiPencilOutline,
    onAction: async () => {
      if (await modalManager.show(RenameApiTokenModal, { token })) {
        await invalidateAll();
      }
    },
  });

  const rotateAction = (token: ApiTokenDto): ActionItem => ({
    title: $t`Regenerate`,
    icon: mdiRefresh,
    onAction: async () =>
      showSecret(await modalManager.show(RotateApiTokenModal, { token })),
  });

  const revokeAction = (token: ApiTokenDto): ActionItem => ({
    title: $t`Revoke`,
    icon: mdiDeleteOutline,
    color: "danger",
    onAction: async () => {
      const confirmed = await modalManager.showDialog({
        title: $t({
          message: 'Revoke "{name}"?',
          values: { name: token.name },
        }),
        prompt: $t`Anything using this token stops working right away. This cannot be undone.`,
        confirmText: $t`Revoke`,
        confirmColor: "danger",
      });
      if (!confirmed) {
        return;
      }
      try {
        await revokeApiToken(token.id);
        toastManager.success(
          $t({
            message: 'Revoked API token "{name}"',
            values: { name: token.name },
          }),
        );
        await invalidateAll();
      } catch (error) {
        handleError(error, $t`Unable to revoke this API token.`);
      }
    },
  });
</script>

<svelte:head><title>{$t`API tokens`} &middot; FUTO Backups</title></svelte:head>

<Stack gap={6}>
  <Stack gap={2}>
    <Heading tag="h1" size="medium">{$t`API tokens`}</Heading>
    <Text color="muted"
      >{$t`Let scripts and other tools use the FUTO Backups API on your behalf. Each token can do only what you allow, until it expires or you revoke it.`}</Text
    >
  </Stack>

  <StackList>
    {#snippet title()}
      {$t`Tokens`}
    {/snippet}

    {#snippet action()}
      <Button
        size="small"
        variant="ghost"
        leadingIcon={mdiPlus}
        onclick={create}>{$t`Create API token`}</Button
      >
    {/snippet}

    {#each data.tokens as token (token.id)}
      <StackListItem
        title={token.name}
        actions={[
          renameAction(token),
          rotateAction(token),
          revokeAction(token),
        ]}
      >
        {#snippet icon()}
          <Icon icon={mdiKeyVariant} />
        {/snippet}

        <span class="font-mono">{token.prefix}…</span>
        &middot; {scopeSummary(token)}
        <br />
        {#if token.lastUsedAt}
          {$t`Used`}
          <RelativeTime time={token.lastUsedAt} />
          {#if token.lastUsedIp}
            &middot; {token.lastUsedIp}
          {/if}
        {:else}
          {$t`Never used`}
        {/if}

        {#snippet trailing()}
          {#if token.expiresAt === null}
            <Badge size="small" color="warning">{$t`Never expires`}</Badge>
          {:else if isExpired(token)}
            <Badge size="small" color="danger"
              >{$t`Expired ${formatShortDate(token.expiresAt)}`}</Badge
            >
          {:else}
            <Badge size="small" color="secondary"
              >{$t`Expires ${formatShortDate(token.expiresAt)}`}</Badge
            >
          {/if}
        {/snippet}
      </StackListItem>
    {:else}
      <div class="p-4">
        <Text color="muted">{$t`No API tokens yet.`}</Text>
      </div>
    {/each}
  </StackList>
</Stack>
