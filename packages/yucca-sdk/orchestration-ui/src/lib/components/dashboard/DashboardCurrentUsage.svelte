<script lang="ts">
  import { useBilling } from "$lib/services/backend.service";
  import { formatMoney, formatUtcDate } from "$lib/utils/format";
  import { Card, CardBody } from "@immich/ui";
  import { mdiChartBar } from "@mdi/js";
  import { t } from "svelte-i18n-lingui";
  import VisualisationGauge from "../ui/VisualisationGauge.svelte";

  const billing = useBilling();

  const content = $derived.by(() => {
    if (!billing.isSuccess || !billing.data) {
      return "—";
    }

    const { started, startsAt, estimate } = billing.data;
    if (started) {
      return estimate ? formatMoney(estimate.amount, estimate.currency) : "—";
    }

    return startsAt ? $t`Free until ${formatUtcDate(startsAt)}` : $t`Free`;
  });
</script>

<Card class="border-primary-100 shadow-none">
  <CardBody>
    <VisualisationGauge title={$t`Current usage`} {content} icon={mdiChartBar} />
  </CardBody>
</Card>
