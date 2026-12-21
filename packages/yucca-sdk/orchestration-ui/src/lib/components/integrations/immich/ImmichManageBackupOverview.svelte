<script lang="ts">
  import BackupProgressLine from "$lib/components/backups/BackupProgressLine.svelte";
  import StackList from "$lib/components/ui/StackList.svelte";
  import StackListItem from "$lib/components/ui/StackListItem.svelte";
  import RelativeTime from "$lib/components/util/RelativeTime.svelte";
  import type { LocalRepositoryDto, ScheduleDto } from "$lib/fetch-client";
  import { handleStartYuccaLogin } from "$lib/services/backend.service";
  import type { ImmichBackupStatus } from "$lib/services/immich.integration.service";
  import { handleCancelJob, handleViewJob } from "$lib/services/job.service";
  import { handleCreateBackup } from "$lib/services/repository.service";
  import {
    handleResumeSchedule,
    useSchedules,
  } from "$lib/services/schedule.service";
  import { describeSchedule } from "$lib/utils/cron";
  import FormatBytes from "$lib/components/util/FormatBytes.svelte";
  import { Button, Icon } from "@immich/ui";
  import {
    mdiAlert,
    mdiArchiveOutline,
    mdiCheck,
    mdiCloudUploadOutline,
    mdiInformation,
    mdiProgressUpload,
    mdiStopCircleOutline,
  } from "@mdi/js";
  import { T, t } from "svelte-i18n-lingui";

  type Props = {
    repository: LocalRepositoryDto;
    schedule: ScheduleDto;
    status: ImmichBackupStatus;
    resticMissing?: boolean;
  };

  const { repository, schedule, status, resticMissing = false }: Props = $props();

  const schedules = useSchedules();

  const viewJobId = $derived("jobId" in status ? status.jobId : undefined);

  const appearance = $derived.by(() => {
    switch (status.kind) {
      case "running": {
        return { color: "primary", icon: mdiProgressUpload } as const;
      }
      case "signed-out":
      case "offline":
      case "missing":
      case "failed": {
        return { color: "danger", icon: mdiAlert } as const;
      }
      case "warn": {
        return { color: "warning", icon: mdiAlert } as const;
      }
      case "unknown":
      case "incomplete":
      case "cancelled": {
        return { color: "warning", icon: mdiAlert } as const;
      }
      case "complete": {
        return { color: "success", icon: mdiCheck } as const;
      }
      default: {
        return { color: "warning", icon: mdiInformation } as const;
      }
    }
  });

</script>

<StackList>
  <StackListItem title={$t`Your library backup`} footerColor={appearance.color}>
    {#snippet icon()}
      <Icon icon={mdiArchiveOutline} />
    {/snippet}

    <FormatBytes bytes={repository.meter?.sizeBytes ?? repository.metrics.sizeBytes} /> &middot;
    {#if status.kind === "paused"}
      {$t`Backups paused`}
    {:else if schedules.data}
      {describeSchedule(schedule.cron, schedules.data.defaults, schedules.data.tz)}
    {/if}

    {#snippet trailing()}
      {@const running = status.kind === "running"}
      <Button
        variant="ghost"
        size="small"
        color={running ? "danger" : "primary"}
        class="whitespace-nowrap"
        disabled={!running && resticMissing}
        leadingIcon={running ? mdiStopCircleOutline : mdiCloudUploadOutline}
        onclick={() =>
          void (status.kind === "running"
            ? handleCancelJob(status.jobId, "backup")
            : handleCreateBackup(repository.id))}
      >
        {running ? $t`Cancel backup` : $t`Back up now`}
      </Button>
    {/snippet}

    {#snippet footer()}
      <Icon icon={appearance.icon} />

      {#if status.kind === "signed-out"}
        <span>
          <T msg="Signed out of FUTO Backups, so new backups cannot start. # to resume them.">
            <button
              type="button"
              class="cursor-pointer font-medium underline"
              onclick={() => handleStartYuccaLogin()}
              >{$t`Log in again`}</button
            >
          </T>
        </span>
      {:else if status.kind === "offline"}
        {$t`Backup storage is offline.`}
      {:else if status.kind === "missing"}
        {$t`Backup is missing on the service.`}
      {:else if status.kind === "running"}
        <span class="flex-1">
          {status.queued ? $t`Backup queued` : $t`Backup in progress`}
          &middot;
          <BackupProgressLine progress={status.progress} queued={status.queued} />
        </span>
      {:else if status.kind === "failed"}
        {$t`Last backup failed`} <RelativeTime time={status.lastBackup} />
      {:else if status.kind === "warn"}
        {$t`Last backup finished with warnings`} <RelativeTime time={status.lastBackup} />
      {:else if status.kind === "unknown"}
        {$t`Outcome unknown`} <RelativeTime time={status.lastBackup} />
      {:else if status.kind === "incomplete"}
        {$t`Last backup did not complete`} <RelativeTime time={status.lastBackup} />
      {:else if status.kind === "cancelled"}
        {$t`Last backup was cancelled`} <RelativeTime time={status.lastBackup} />
      {:else if status.kind === "complete"}
        {$t`Last backup successful`} <RelativeTime time={status.lastBackup} />
      {:else if status.kind === "paused"}
        <span>
          <T msg="Automatic backups are paused. # scheduled backups or start one manually.">
            <button
              type="button"
              class="cursor-pointer font-medium underline"
              onclick={() => void handleResumeSchedule(schedule.id, schedule.name)}
              >{$t`Enable`}</button
            >
          </T>
        </span>
      {:else}
        {$t`Backup is yet to run.`}
      {/if}

      {#if viewJobId}
        <button
          type="button"
          class="ms-auto cursor-pointer font-medium whitespace-nowrap underline"
          onclick={() => handleViewJob(viewJobId)}
        >
          {status.kind === "running" ? $t`View progress` : $t`View details`}
        </button>
      {/if}
    {/snippet}
  </StackListItem>
</StackList>
