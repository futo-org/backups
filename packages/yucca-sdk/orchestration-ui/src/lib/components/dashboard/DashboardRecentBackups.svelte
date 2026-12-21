<script lang="ts">
  import type { LocalRepositoryDto } from "$lib/fetch-client";
  import FormatBytes from "$lib/components/util/FormatBytes.svelte";
  import {
    Icon,
    modalManager,
    type ActionItem,
  } from "@immich/ui";
  import {
    mdiCloudAlertOutline,
    mdiCloudCheckOutline,
    mdiCloudOffOutline,
    mdiCloudUploadOutline,
    mdiHistory,
  } from "@mdi/js";
  import { getProvider } from "$lib/providers";
  import { handleViewJob } from "$lib/services/job.service";
  import { getBackupState, isBackupActive } from "$lib/utils/backup-status";
  import BackupProgressLine from "../backups/BackupProgressLine.svelte";
  import MetricsHistoryModal from "../backups/metrics-history/MetricsHistoryModal.svelte";
  import StackList from "../ui/StackList.svelte";
  import StackListPlaceholder from "../ui/StackListPlaceholder.svelte";
  import StackListItem from "../ui/StackListItem.svelte";
  import RelativeTime from "../util/RelativeTime.svelte";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    repositories: LocalRepositoryDto[];
  };

  const { repositories }: Props = $props();

  const local = getProvider().api === "orchestrator";

  const withState = $derived(
    repositories.map((repository) => ({
      repository,
      backupState: getBackupState(repository),
    })),
  );

  const recentAttempts = $derived([
    ...withState.filter(({ backupState }) => isBackupActive(backupState)),
    ...withState
      .filter(
        ({ backupState }) => !isBackupActive(backupState) && backupState.last,
      )
      .toSorted(
        (a, b) =>
          Date.parse(b.backupState.last!.at) -
          Date.parse(a.backupState.last!.at),
      )
      .slice(0, 5),
  ]);

  const getActions = (repository: LocalRepositoryDto): ActionItem[] =>
    local
      ? []
      : [
          {
            title: $t`View history`,
            icon: mdiHistory,
            onAction: () =>
              void modalManager.open(MetricsHistoryModal, { repository }),
          },
        ];
</script>

<StackList>
  {#snippet title()}
    {$t`Recent backups`}
  {/snippet}

  {#if recentAttempts.length === 0}
    <StackListPlaceholder>
      {$t`Completed backups will appear here after your first backup finishes.`}
    </StackListPlaceholder>
  {/if}

  {#each recentAttempts as { repository, backupState } (repository.id)}
    {@const active = isBackupActive(backupState)}
    {@const failed = backupState.state === "failed"}
    {@const warned =
      backupState.state === "unknown" ||
      backupState.state === "warn" ||
      backupState.state === "incomplete" ||
      backupState.state === "cancelled"}
    {@const jobId = backupState.jobId ?? backupState.last?.jobId}

    <StackListItem
      title={repository.name}
      color={active
        ? "primary"
        : failed
          ? "danger"
          : warned
            ? "warning"
            : "success"}
      actions={getActions(repository)}
      onclick={jobId ? () => handleViewJob(jobId) : undefined}
    >
      {#snippet icon()}
        <Icon
          icon={active
            ? mdiCloudUploadOutline
            : failed
              ? mdiCloudOffOutline
              : warned && backupState.state !== "warn"
                ? mdiCloudAlertOutline
                : mdiCloudCheckOutline}
        />
      {/snippet}

      {#if active}
        {backupState.state === "queued" ? $t`Backup queued` : $t`Backing up`}
        &middot;
        <BackupProgressLine
          progress={backupState.progress}
          queued={backupState.state === "queued"}
        />
      {:else}
        {#if failed}
          {$t`Failed`}
        {:else if backupState.state === "unknown"}
          {$t`Outcome unknown`}
        {:else if backupState.state === "warn"}
          {$t`Backed up with warnings`}
        {:else if backupState.state === "cancelled"}
          {$t`Cancelled`}
        {:else if backupState.state === "incomplete"}
          {$t`Interrupted`}
        {:else}
          {$t`Backed up`}
        {/if}
        <RelativeTime time={backupState.last!.at} /> &middot;
        <FormatBytes
          bytes={repository.meter?.sizeBytes ?? repository.metrics.sizeBytes}
        />
      {/if}
      {#if backupState.state !== "complete"}
        &middot;
        {#if backupState.lastSuccessfulBackup}
          {$t`Last complete backup`} <RelativeTime time={backupState.lastSuccessfulBackup} />
        {:else}
          {$t`No complete backup recorded`}
        {/if}
      {/if}
    </StackListItem>
  {/each}
</StackList>
