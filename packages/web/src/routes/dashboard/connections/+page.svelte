<script lang="ts">
  import { invalidateAll } from "$app/navigation";
  import { CONNECTION_TYPES } from "$lib/components/connections/connection-types";
  import DeleteConnectionModal from "$lib/components/connections/DeleteConnectionModal.svelte";
  import RenameConnectionModal from "$lib/components/connections/RenameConnectionModal.svelte";
  import { connectionKeys } from "$lib/services/onboarding.service";
  import {
    queryClient,
    RelativeTime,
    StackList,
    StackListItem,
  } from "@futo-org/backups-orchestrator-ui";
  import {
    type ConnectionDto,
    type RepositoryWithMetricsDto,
  } from "@futo-org/backups-api-client";
  import FormatBytes from "$lib/components/FormatBytes.svelte";
  import {
    Badge,
    Button,
    HStack,
    Heading,
    Icon,
    Stack,
    Text,
    modalManager,
    type ActionItem,
  } from "@immich/ui";
  import {
    mdiArchiveOutline,
    mdiDeleteOutline,
    mdiOpenInNew,
    mdiPencilOutline,
  } from "@mdi/js";
  import { plural, t } from "svelte-i18n-lingui";

  const { data } = $props();

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: connectionKeys.all });
    await invalidateAll();
  };

  const renameAction = (connection: ConnectionDto): ActionItem => ({
    title: $t`Rename`,
    icon: mdiPencilOutline,
    onAction: async () => {
      const renamed = await modalManager.show(RenameConnectionModal, {
        connection,
      });
      if (renamed) {
        await refresh();
      }
    },
  });

  const deleteAction = (connection: ConnectionDto): ActionItem => ({
    title: $t`Delete`,
    icon: mdiDeleteOutline,
    color: "danger",
    onAction: async () => {
      const deleted = await modalManager.show(DeleteConnectionModal, {
        connection,
      });
      if (deleted) {
        await refresh();
      }
    },
  });

  const repositoriesByConnection = $derived.by(() => {
    const map = new Map<string, RepositoryWithMetricsDto[]>();
    for (const repository of data.repositories) {
      const list = map.get(repository.connectionId) ?? [];
      list.push(repository);
      map.set(repository.connectionId, list);
    }
    return map;
  });

  const isOverdue = (repository: RepositoryWithMetricsDto) =>
    Boolean(repository.schedule?.overdueSince);

  const connectionsByType = $derived.by(() => {
    const map = new Map<string, ConnectionDto[]>();
    for (const connection of data.connections) {
      const list = map.get(connection.type) ?? [];
      list.push(connection);
      map.set(connection.type, list);
    }
    return map;
  });
</script>

{#snippet installGuide(href: string)}
  <Button
    {href}
    target="_blank"
    rel="noreferrer"
    size="small"
    variant="ghost"
    trailingIcon={mdiOpenInNew}>{$t`Install guide`}</Button
  >
{/snippet}

<svelte:head><title>{$t`Connections`} &middot; FUTO Backups</title></svelte:head
>

<Stack gap={6}>
  <Stack gap={2}>
    <Heading tag="h1" size="medium">{$t`Connections`}</Heading>

    <Text color="muted"
      >{$t`Connections are the sources of data that back up to us. Right now, that's mostly Immich.`}</Text
    >
  </Stack>

  {#each CONNECTION_TYPES as meta (meta.type)}
    {@const connections = connectionsByType.get(meta.type) ?? []}

    {#if connections.length === 0}
      <Stack gap={2}>
        <HStack class="justify-between px-1">
          <Heading tag="h2" size="tiny">{meta.label}</Heading>
          {#if meta.docsUrl}
            {@render installGuide(meta.docsUrl)}
          {/if}
        </HStack>
        <Text size="small" color="muted" class="px-1">{meta.limitation}</Text>
      </Stack>
    {:else}
      <StackList>
        {#snippet title()}
          {meta.label}
        {/snippet}

        {#snippet action()}
          {#if meta.docsUrl}
            {@render installGuide(meta.docsUrl)}
          {/if}
        {/snippet}

        {#each connections as connection (connection.id)}
          {@const repositories =
            repositoriesByConnection.get(connection.id) ?? []}
          <StackListItem
            title={connection.name}
            actions={[renameAction(connection), deleteAction(connection)]}
          >
            {#snippet icon()}
              <Icon icon={meta.icon} />
            {/snippet}

            {$plural(connection.repositoryCount, {
              one: "# repository",
              other: "# repositories",
            })} &middot;
            <FormatBytes bytes={connection.billableBytes} />
            {$t`billed`}

            {#snippet trailing()}
              <HStack gap={2}>
                {#if repositories.some(isOverdue)}
                  <Badge size="small" color="danger">{$t`Backup missed`}</Badge>
                {/if}
                <Badge size="small" color="primary">{meta.label}</Badge>
              </HStack>
            {/snippet}
          </StackListItem>

          {#if repositories.length > 0}
            <div class="divide-y pl-9">
              {#each repositories as repository (repository.id)}
                <StackListItem title={repository.name}>
                  {#snippet icon()}
                    <Icon icon={mdiArchiveOutline} />
                  {/snippet}

                  <FormatBytes
                    bytes={repository.meter?.sizeBytes ??
                      repository.metrics.sizeBytes}
                  />
                  &middot;
                  {#if repository.metrics.lastBackup}
                    {$t`Last attempt`}
                    <RelativeTime time={repository.metrics.lastBackup} />
                  {:else}
                    {$t`Never backed up`}
                  {/if}

                  &middot;
                  {#if repository.metrics.lastSuccessfulBackup}
                    {$t`Last complete backup`}
                    <RelativeTime
                      time={repository.metrics.lastSuccessfulBackup}
                    />
                  {:else}
                    {$t`No complete backup recorded`}
                  {/if}

                  {#snippet trailing()}
                    {#if isOverdue(repository)}
                      <Badge size="small" color="danger"
                        >{$t`Backup missed`}</Badge
                      >
                    {/if}
                  {/snippet}
                </StackListItem>
              {/each}
            </div>
          {/if}
        {/each}
      </StackList>
    {/if}
  {/each}
</Stack>
