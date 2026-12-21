<script lang="ts">
  import type { LocalRepositoryDto } from "$lib/fetch-client";
  import { getProvider } from "$lib/providers";
  import { useBackends } from "$lib/services/backend.service";
  import { getRepositoryActions } from "$lib/services/repository.service";
  import { handleViewJob } from "$lib/services/job.service";
  import { getBackupState, isBackupActive } from "$lib/utils/backup-status";
  import RelativeTime from "../util/RelativeTime.svelte";
  import FormatBytes from "$lib/components/util/FormatBytes.svelte";
  import { Badge, Icon, type ActionItem } from "@immich/ui";
  import { mdiArchiveOutline, mdiProgressUpload } from "@mdi/js";
  import StackListItem from "../ui/StackListItem.svelte";
  import BackupProgressLine from "./BackupProgressLine.svelte";
  import BackupStateBadge from "./BackupStateBadge.svelte";
  import { t, msg } from "svelte-i18n-lingui";

  type Props = {
    repository: LocalRepositoryDto;
  };

  const { repository }: Props = $props();

  const local = getProvider().api === "orchestrator";

  const backends = local ? useBackends() : undefined;
  const webUrl = $derived(
    backends?.data?.find(({ id }) => id === repository.backends?.primary.id)
      ?.webUrl,
  );

  const BackendNames = {
    yucca: msg`FUTO Backups`,
    local: msg`Local storage`,
    s3: msg`S3 server`,
  };

  const backupState = $derived(getBackupState(repository));
  const activeJobId = $derived(
    isBackupActive(backupState) ? backupState.jobId : undefined,
  );

  const {
    BackupNow,
    Snapshots,
    History,
    Configure,
    Import,
    MetricsHistory,
    Delete,
    ManageOnWebApp,
  } = $derived(getRepositoryActions(repository, $t, local, webUrl));

  const ViewProgress: ActionItem = $derived({
    title: $t`View progress`,
    icon: mdiProgressUpload,
    onAction: () => handleViewJob(activeJobId!),
    $if: () => activeJobId !== undefined,
  });
</script>

<StackListItem
  title={repository.name}
  color={backupState.state === "failed" ? "danger" : "primary"}
  onclick={activeJobId ? () => handleViewJob(activeJobId) : undefined}
  actions={[
    ViewProgress,
    BackupNow,
    Snapshots,
    History,
    Configure,
    Import,
    MetricsHistory,
    Delete,
    ManageOnWebApp,
  ]}
>
  {#snippet icon()}
    <Icon icon={mdiArchiveOutline} />
  {/snippet}

  {#if repository.backends}
    {$t(BackendNames[repository.backends.primary.type])} &middot;
  {/if}

  <FormatBytes bytes={repository.meter?.sizeBytes ?? repository.metrics.sizeBytes} />

  {#if repository.worm}
    &middot; {$t`write-only`}
  {/if}

  {#if repository.configuration?.restoreOnly}
    &middot; {$t`restore-only`}
  {/if}

  {#if activeJobId}
    &middot;
    <BackupProgressLine
      progress={backupState.progress}
      queued={backupState.state === "queued"}
      compact
    />
  {/if}

  &middot;
  {#if backupState.lastSuccessfulBackup}
    {$t`Last complete backup`} <RelativeTime time={backupState.lastSuccessfulBackup} />
  {:else}
    {$t`No complete backup recorded`}
  {/if}
  {#snippet trailing()}
    {#if repository.backends && !repository.backends.primary.online}
      <Badge size="tiny" color="danger">{$t`Offline`}</Badge>
    {/if}

    <BackupStateBadge {backupState} />
  {/snippet}
</StackListItem>
