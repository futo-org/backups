<script lang="ts">
  import RelativeTime from "$lib/components/util/RelativeTime.svelte";
  import type { RepositoryBackupStateDto } from "$lib/fetch-client";
  import { handleViewJob } from "$lib/services/job.service";
  import {
    getRunningBadgeText,
    isBackupActive,
  } from "$lib/utils/backup-status";
  import { Badge } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    backupState: RepositoryBackupStateDto;
  };

  const { backupState }: Props = $props();

  const jobId = $derived(backupState.jobId ?? backupState.last?.jobId);
  const label = $derived(
    isBackupActive(backupState) ? $t`View backup progress` : $t`View backup log`,
  );
</script>

{#snippet badge()}
  {#if backupState.state === "running"}
    <Badge size="tiny" color="primary">
      <span class="tabular-nums">{getRunningBadgeText(backupState.progress)}</span>
    </Badge>
  {:else if backupState.state === "queued"}
    <Badge size="tiny" color="primary">{$t`Queued`}</Badge>
  {:else if backupState.state === "failed"}
    <Badge size="tiny" color="danger">
      {$t`Failed`}
      {#if backupState.last}<RelativeTime time={backupState.last.at} />{/if}
    </Badge>
  {:else if backupState.state === "warn"}
    <Badge size="tiny" color="warning">
      {$t`Warnings`}
      {#if backupState.last}<RelativeTime time={backupState.last.at} />{/if}
    </Badge>
  {:else if backupState.state === "cancelled"}
    <Badge size="tiny" color="warning">
      {$t`Cancelled`}
      {#if backupState.last}<RelativeTime time={backupState.last.at} />{/if}
    </Badge>
  {:else if backupState.state === "incomplete"}
    <Badge size="tiny" color="warning">
      {$t`Interrupted`}
      {#if backupState.last}<RelativeTime time={backupState.last.at} />{/if}
    </Badge>
  {:else if backupState.state === "unknown"}
    <Badge size="tiny" color="warning">
      {$t`Outcome unknown`}
      {#if backupState.last}<RelativeTime time={backupState.last.at} />{/if}
    </Badge>
  {:else if backupState.state === "complete"}
    <Badge size="tiny" color="success">
      {$t`Successful`}
      {#if backupState.last}<RelativeTime time={backupState.last.at} />{/if}
    </Badge>
  {:else}
    <Badge size="tiny" color="warning">{$t`Never backed up`}</Badge>
  {/if}
{/snippet}

{#if jobId}
  <button
    type="button"
    class="cursor-pointer rounded-full"
    title={label}
    onclick={() => handleViewJob(jobId)}
  >
    {@render badge()}
  </button>
{:else}
  {@render badge()}
{/if}
