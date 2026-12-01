<script lang="ts">
  import {
    getResticEndpointBaseUrl,
    useResticEndpoints,
  } from "$lib/services/resticEndpoint.service";
  import { Alert, Button, HStack, modalManager, Stack, Text } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";
  import StackList from "../ui/StackList.svelte";
  import StackListPlaceholder from "../ui/StackListPlaceholder.svelte";
  import Suspense from "../util/Suspense.svelte";
  import CreateResticEndpointModal from "./dialogs/CreateResticEndpointModal.svelte";
  import ResticEndpointSecretModal from "./dialogs/ResticEndpointSecretModal.svelte";
  import ResticEndpointItem from "./ResticEndpointItem.svelte";

  const endpointsQuery = useResticEndpoints();

  const baseUrl = $derived(
    endpointsQuery.data
      ? getResticEndpointBaseUrl(endpointsQuery.data, window.location)
      : undefined,
  );

  const onCreate = async () => {
    const created = await modalManager.show(CreateResticEndpointModal, {});
    if (created) {
      await modalManager.show(ResticEndpointSecretModal, {
        ...created,
        baseUrl,
        created: true,
      });
    }
  };
</script>

<Stack gap={2}>
  <Suspense query={endpointsQuery}>
    {#snippet children({ enabled, endpoints, port })}
      {#if !enabled}
        <Alert color="info">
          <Text class="grow"
            >{$t`Restic endpoints are not enabled on this instance. Set YUCCA_RESTIC_ENDPOINTS_LISTEN to turn them on.`}</Text
          >
        </Alert>
      {:else if port === undefined}
        <Alert color="warning">
          <Text class="grow"
            >{$t`The restic endpoint listener is not running. Connect this instance to FUTO Backups and check the server logs.`}</Text
          >
        </Alert>
      {/if}

      <StackList>
        {#snippet title()}{$t`Restic Endpoints`}{/snippet}

        {#each endpoints as endpoint (endpoint.id)}
          <ResticEndpointItem {endpoint} {baseUrl} />
        {/each}

        {#if endpoints.length === 0}
          <StackListPlaceholder
            >{$t`No restic endpoints yet. Create one to back up another machine with restic through this instance.`}</StackListPlaceholder
          >
        {/if}
      </StackList>

      {#if enabled}
        <HStack>
          <Button
            shape="round"
            size="tiny"
            variant="outline"
            onclick={onCreate}>{$t`Create new restic endpoint`}</Button
          >
        </HStack>
      {/if}
    {/snippet}
  </Suspense>
</Stack>
