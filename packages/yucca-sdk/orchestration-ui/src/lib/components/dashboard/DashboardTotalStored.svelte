<script lang="ts">
  import type { LocalRepositoryDto } from "$lib/fetch-client";
  import { Card, CardBody, getByteUnitString } from "@immich/ui";
  import { mdiHarddisk } from "@mdi/js";
  import VisualisationGauge from "../ui/VisualisationGauge.svelte";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    repositories: LocalRepositoryDto[];
  };

  const { repositories }: Props = $props();

  const billableStored = $derived(
    repositories.reduce((sum, repo) => sum + (repo.meter?.sizeBytes ?? 0), 0),
  );
</script>

<Card class="border-primary-100 shadow-none">
  <CardBody>
    <VisualisationGauge
      title={$t`Billable storage (on FUTO servers)`}
      icon={mdiHarddisk}
      content={getByteUnitString(billableStored)}
    />
  </CardBody>
</Card>
