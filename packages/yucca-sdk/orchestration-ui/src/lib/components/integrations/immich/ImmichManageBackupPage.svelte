<script lang="ts" module>
  import type { ActionItem } from "@immich/ui";
  import type { Snippet } from "svelte";

  export type BackupsPageLayout = Snippet<
    [{ actions: ActionItem[]; children: Snippet }]
  >;
</script>

<script lang="ts">
  import AnnouncementAlerts from "$lib/components/announcements/AnnouncementAlerts.svelte";
  import BackendsList from "$lib/components/backends/BackendsList.svelte";
  import BackupTaskMonitor from "$lib/components/backups/BackupTaskMonitor.svelte";
  import RepositoryRunHistory from "$lib/components/backups/run-history/RepositoryRunHistory.svelte";
  import RepositorySnapshotsList from "$lib/components/backups/snapshots-list/RepositorySnapshotsList.svelte";
  import OnEvents from "$lib/components/util/OnEvents.svelte";
  import {
    getBackupPageActions,
    useImmichBackupStatus,
    useImmichBackupStatusEventHandler,
  } from "$lib/services/immich.integration.service";
  import { Alert, Button, Container, HStack, Stack, Text } from "@immich/ui";
  import ImmichDatabaseDumpAlert from "./ImmichDatabaseDumpAlert.svelte";
  import ImmichManageBackupOverview from "./ImmichManageBackupOverview.svelte";
  import ImmichResticMissingAlert from "./ImmichResticMissingAlert.svelte";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    layout: BackupsPageLayout;
    onConfigure: () => void;
    onViewAttempts: () => void;
    onViewSnapshots: () => void;
  };

  const { layout, onConfigure, onViewAttempts, onViewSnapshots }: Props =
    $props();

  const backup = useImmichBackupStatus();

  const { repository, schedule } = $derived(backup);

  const { ViewRecoveryKey, Configure } = $derived(
    getBackupPageActions(repository?.id, onConfigure, $t),
  );
</script>

<OnEvents {...useImmichBackupStatusEventHandler()} />
<BackupTaskMonitor />

{#snippet content()}
  <Container size="medium" center>
    {#if repository && schedule}
      <Stack class="mt-4" gap={6}>
        <AnnouncementAlerts />
        <ImmichResticMissingAlert />
        <Alert color="info" title={$t`FUTO Backups is in beta`}>
          <Stack gap={3}>
            <Text size="small">
              {$t`This is an early version of FUTO Backups. The service may be reset and your backup data may be deleted when the beta ends. Please don't rely on it as your only backup.`}
            </Text>
            <HStack gap={2}>
              <Button
                href="https://github.com/futo-org/backups/issues"
                target="_blank"
                size="small"
                shape="round"
                color="primary"
              >
                {$t`Report An Issue`}
              </Button>
              <Button
                href="https://docs.futo.cloud/help/support"
                target="_blank"
                size="small"
                shape="round"
                variant="ghost"
              >
                {$t`Get Support`}
              </Button>
            </HStack>
          </Stack>
        </Alert>
        <ImmichDatabaseDumpAlert />
        <ImmichManageBackupOverview
          {repository}
          {schedule}
          status={backup.status}
          resticMissing={backup.resticMissing}
        />
        <BackendsList {repository} />
        <RepositoryRunHistory {repository} onViewAll={onViewAttempts} />
        <RepositorySnapshotsList
          {repository}
          immich
          limit={5}
          onViewAll={onViewSnapshots}
        />
      </Stack>
    {/if}
  </Container>
{/snippet}

{@render layout({ actions: [ViewRecoveryKey, Configure], children: content })}
