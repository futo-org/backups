<script lang="ts">
  import { useBackends } from "$lib/services/backend.service";
  import {
    getResticEndpointBaseUrl,
    useResticEndpoints,
  } from "$lib/services/resticEndpoint.service";
  import {
    Alert,
    Button,
    Code,
    HStack,
    modalManager,
    Stack,
    Text,
  } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";
  import StackList from "../ui/StackList.svelte";
  import StackListPlaceholder from "../ui/StackListPlaceholder.svelte";
  import StepNumber from "../ui/StepNumber.svelte";
  import Suspense from "../util/Suspense.svelte";
  import CreateResticEndpointModal from "./dialogs/CreateResticEndpointModal.svelte";
  import ResticEndpointSecretModal from "./dialogs/ResticEndpointSecretModal.svelte";
  import ResticEndpointItem from "./ResticEndpointItem.svelte";

  const endpointsQuery = useResticEndpoints();
  const backendsQuery = useBackends();

  const linked = $derived(
    backendsQuery.data?.some((backend) => backend.type === "yucca"),
  );

  const baseUrl = $derived(
    endpointsQuery.data
      ? getResticEndpointBaseUrl(endpointsQuery.data, window.location)
      : undefined,
  );

  const steps = $derived([
    $t`Create an endpoint below. It gets its own repository in your FUTO Backups account and a secret that is shown once.`,
    $t`Copy the repository URL it shows. It already contains the endpoint name and secret.`,
    $t`On the other computer, set RESTIC_REPOSITORY to that URL and use restic as usual:`,
  ]);

  const onCreate = async () => {
    const created = await modalManager.show(CreateResticEndpointModal, {});
    if (created) {
      await modalManager.show(ResticEndpointSecretModal, {
        ...created,
        baseUrl,
        created: created.newRepository,
      });
    }
  };
</script>

<Stack gap={4}>
  <Stack gap={2}>
    <Text
      >{$t`Restic endpoints let other computers back up to FUTO Backups through this server with the standard restic command-line tool, without installing FUTO Backups on them. Use one per computer or per backup.`}</Text
    >

    <Stack gap={2}>
      {#each steps as step, index (step)}
        <HStack gap={3} class="items-start">
          <StepNumber step={index + 1} size="small" />
          <Text size="small">{step}</Text>
        </HStack>
      {/each}
    </Stack>

    <Code class="block rounded-lg p-3 whitespace-pre-wrap break-all"
      >{`export RESTIC_REPOSITORY='<repository URL>'
restic init
restic backup ~/Documents`}</Code
    >

    <Text size="small" color="muted"
      >{$t`restic asks for a repository password. It encrypts the data on that computer and is never sent to this server or FUTO Backups, so keep it safe: nobody can recover it. Run restic init only once, for a new repository.`}</Text
    >
  </Stack>

  <Suspense query={endpointsQuery}>
    {#snippet children({ enabled, endpoints, port })}
      {#if !enabled}
        <Alert color="info">
          <Text class="grow"
            >{$t`Restic endpoints are turned off on this server. Set YUCCA_RESTIC_ENDPOINTS_LISTEN (for example 0.0.0.0:22677), publish that port and restart to turn them on.`}</Text
          >
        </Alert>
      {:else if linked === false}
        <Alert color="info">
          <Text class="grow"
            >{$t`Restic endpoints store their data in FUTO Backups. Log in with FUTO Backups in Settings to use them.`}</Text
          >
        </Alert>
      {:else if linked && port === undefined}
        <Alert color="warning">
          <Text class="grow"
            >{$t`The restic endpoint listener is not running, so clients cannot connect. Make sure YUCCA_RESTIC_ENDPOINTS_LISTEN is set to a free address and port (for example 0.0.0.0:22677) and that restic-proxy is installed (the Docker image includes it). Otherwise, check the server logs.`}</Text
          >
        </Alert>
      {/if}

      <StackList>
        {#snippet title()}{$t`Your endpoints`}{/snippet}

        {#each endpoints as endpoint (endpoint.id)}
          <ResticEndpointItem {endpoint} {baseUrl} />
        {/each}

        {#if endpoints.length === 0}
          <StackListPlaceholder>{$t`No restic endpoints yet.`}</StackListPlaceholder
          >
        {/if}
      </StackList>

      {#if enabled && linked}
        <HStack>
          <Button
            shape="round"
            size="tiny"
            variant="outline"
            onclick={onCreate}>{$t`Create restic endpoint`}</Button
          >
        </HStack>
      {/if}
    {/snippet}
  </Suspense>
</Stack>
