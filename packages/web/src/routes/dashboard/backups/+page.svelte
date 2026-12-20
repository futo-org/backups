<script lang="ts">
  import { BackupsList } from "@futo-org/backups-orchestrator-ui";
  import { mdiCloudDownloadOutline } from "@mdi/js";
  import { Button, Heading, Stack } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  const { data } = $props();
</script>

<svelte:head><title>Backups &middot; FUTO Backups</title></svelte:head>

<Stack gap={6}>
  <div class="flex flex-wrap items-center justify-between gap-3">
    <Heading tag="h1" size="medium">{$t`Backups`}</Heading>
    {#if data.user?.features["restic-import"] && data.user.features["connection-restic"] && data.showBilling}
      <Button
        href="/dashboard/backups/import"
        leadingIcon={mdiCloudDownloadOutline}>{$t`Copy from B2 or S3`}</Button
      >
    {/if}
  </div>

  <BackupsList initialData={data.initialData} />
</Stack>
