<script lang="ts">
  import type { LocalRepositoryDto } from "$lib/fetch-client";
  import {
    Card,
    CardBody,
    getByteUnitString,
    HStack,
    Icon,
    Stack,
    Text,
    Tooltip,
  } from "@immich/ui";
  import { mdiHarddisk, mdiInformationOutline } from "@mdi/js";
  import VisualisationGauge from "../ui/VisualisationGauge.svelte";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    repositories: LocalRepositoryDto[];
  };

  const { repositories }: Props = $props();

  const billableStored = $derived(
    repositories.reduce((sum, repo) => sum + (repo.meter?.sizeBytes ?? 0), 0),
  );

  const estimatedStored = $derived(
    repositories.reduce((sum, repo) => sum + (repo.metrics?.sizeBytes ?? 0), 0),
  );

  const difference = $derived(
    $t`The local estimate counts your backups after dedup and compression; billable storage also includes data not yet pruned, and either figure can be incomplete or out of date.`,
  );
</script>

<Card class="border-primary-100 shadow-none">
  <CardBody>
    <Stack gap={3}>
      <VisualisationGauge
        title={$t`Billable storage (on FUTO servers)`}
        icon={mdiHarddisk}
        content={getByteUnitString(billableStored)}
      />

      <HStack gap={1} class="items-center">
        <Text size="small" color="secondary" class="tabular-nums">
          {$t({
            message: "Local estimate (after dedup/compression): {size}",
            values: { size: getByteUnitString(estimatedStored) },
          })}
        </Text>
        <Tooltip text={difference}>
          {#snippet child({ props })}
            <button {...props} type="button" aria-label={difference}>
              <Icon icon={mdiInformationOutline} size="16" color="muted" />
            </button>
          {/snippet}
        </Tooltip>
      </HStack>
    </Stack>
  </CardBody>
</Card>
