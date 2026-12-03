<script lang="ts">
  import { useBillableBytes } from "$lib/services/backend.service";
  import { Card, CardBody, getByteUnitString } from "@immich/ui";
  import { mdiHarddisk } from "@mdi/js";
  import VisualisationGauge from "../ui/VisualisationGauge.svelte";
  import { t } from "svelte-i18n-lingui";

  const billableBytes = useBillableBytes();
</script>

<Card class="border-primary-100 shadow-none">
  <CardBody>
    <VisualisationGauge
      title={$t`Billable storage`}
      icon={mdiHarddisk}
      content={billableBytes.isSuccess
        ? getByteUnitString(billableBytes.data)
        : "—"}
    />
  </CardBody>
</Card>
