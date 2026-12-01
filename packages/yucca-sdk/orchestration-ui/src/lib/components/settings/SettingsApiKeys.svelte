<script lang="ts">
  import Accordion from "$lib/components/ui/Accordion.svelte";
  import StackList from "$lib/components/ui/StackList.svelte";
  import StackListPlaceholder from "$lib/components/ui/StackListPlaceholder.svelte";
  import Suspense from "$lib/components/util/Suspense.svelte";
  import {
    isApiKeysUnavailable,
    useApiKeys,
  } from "$lib/services/apiKey.service";
  import { Button, HStack, modalManager, Stack } from "@immich/ui";
  import { mdiKeyVariant } from "@mdi/js";
  import { t } from "svelte-i18n-lingui";
  import ApiKeyItem from "./apiKeys/ApiKeyItem.svelte";
  import ApiKeySecretModal from "./apiKeys/ApiKeySecretModal.svelte";
  import CreateApiKeyModal from "./apiKeys/CreateApiKeyModal.svelte";

  const apiKeysQuery = useApiKeys();

  const onCreate = async () => {
    const created = await modalManager.show(CreateApiKeyModal, {});
    if (created) {
      await modalManager.show(ApiKeySecretModal, { secret: created.secret });
    }
  };
</script>

<Accordion
  title={$t`API keys`}
  subtitle={$t`Let scripts and other tools use this app's API, for example to create restic endpoints.`}
  icon={mdiKeyVariant}
>
  {#if isApiKeysUnavailable(apiKeysQuery.error)}
    <StackListPlaceholder
      >{$t`API keys are only needed when this app requires sign-in, and it currently does not.`}</StackListPlaceholder
    >
  {:else}
  <Stack gap={4} class="pt-2">
    <StackList>
      <Suspense query={apiKeysQuery}>
        {#snippet children({ keys })}
          {#each keys as apiKey (apiKey.id)}
            <ApiKeyItem {apiKey} />
          {/each}

          {#if keys.length === 0}
            <StackListPlaceholder>{$t`No API keys yet.`}</StackListPlaceholder>
          {/if}
        {/snippet}
      </Suspense>
    </StackList>

    <HStack>
      <Button shape="round" size="tiny" variant="outline" onclick={onCreate}
        >{$t`Create new API key`}</Button
      >
    </HStack>
  </Stack>
  {/if}
</Accordion>
