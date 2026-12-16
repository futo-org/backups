<script lang="ts">
  import { useBillableBytes } from "$lib/services/backend.service";
  import { formatBytes } from "$lib/utils/format";
  import { Card, CardBody } from "@immich/ui";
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
        ? formatBytes(billableBytes.data)
        : "—"}
    />
  </CardBody>
</Card>
