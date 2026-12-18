<script lang="ts">
  import type { BackendDto, LocalRepositoryDto } from "$lib/fetch-client";
  import { options } from "$lib/options";
  import {
    handleDeleteBackend,
    handleSetupLocalStorage,
    handleSetupS3Storage,
    handleStartYuccaLogin,
    useBackendEventHandler,
    useBackends,
  } from "$lib/services/backend.service";
  import { Button, HStack } from "@immich/ui";
  import { mdiLinkOff } from "@mdi/js";
  import StackList from "../ui/StackList.svelte";
  import OnEvents from "../util/OnEvents.svelte";
  import Suspense from "../util/Suspense.svelte";
  import BackendItem from "./BackendItem.svelte";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    repository?: LocalRepositoryDto;
    actions?: boolean;
    unlink?: boolean;
  };

  const { repository, actions = false, unlink = false }: Props = $props();

  const { advanced } = options;
  const query = useBackends();
  const { onBackendCreate, onBackendDelete } = useBackendEventHandler();

  const linked = $derived(
    query.data?.find((backend) => backend.type === "yucca"),
  );

  const repositoryBackends = $derived(
    repository?.backends
      ? [
          {
            ...repository.backends.primary,
            primary: true,
          },
          ...repository.backends.secondary,
        ]
      : [],
  );
</script>

<OnEvents {onBackendCreate} {onBackendDelete} />

{#snippet heading()}
  {$t`Where your backup is stored`}
{/snippet}

<StackList title={repository ? heading : undefined}>
  <Suspense {query}>
    {#snippet children(backends)}
      {#each backends as backend (backend.id)}
        {@const repositoryBackend = repositoryBackends.find(
          ({ id }) => backend.id === id,
        )}

        {#if typeof repository === typeof repositoryBackend}
          <BackendItem {repository} {backend} {repositoryBackend} />
        {/if}
      {/each}
    {/snippet}
  </Suspense>
</StackList>

{#snippet unlinkButton(backend: BackendDto)}
  <Button
    shape="round"
    size="tiny"
    variant="outline"
    color="danger"
    leadingIcon={mdiLinkOff}
    onclick={() => handleDeleteBackend(backend)}
    >{$t`Unlink FUTO Backups account`}</Button
  >
{/snippet}

{#if actions || $advanced}
  <HStack wrap>
    {#if !linked}
      <Button
        shape="round"
        size="tiny"
        variant="outline"
        onclick={() => handleStartYuccaLogin()}
        >{$t`Log in with FUTO Backups`}</Button
      >
    {:else if !repository || unlink}
      {@render unlinkButton(linked)}
    {/if}
    <Button
      shape="round"
      size="tiny"
      variant="outline"
      onclick={() => void handleSetupLocalStorage()}>{$t`Add local storage`}</Button
    >
    <Button
      shape="round"
      size="tiny"
      variant="outline"
      onclick={() => void handleSetupS3Storage()}>{$t`Add S3 storage`}</Button
    >
  </HStack>
{:else if unlink && linked}
  <HStack wrap>
    {@render unlinkButton(linked)}
  </HStack>
{/if}
