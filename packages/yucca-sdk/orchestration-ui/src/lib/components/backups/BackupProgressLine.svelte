<script lang="ts">
  import type { JobProgressDto } from "$lib/fetch-client";
  import { describeProgress } from "$lib/services/job.service";
  import { now } from "$lib/utils/now";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    progress?: JobProgressDto;
    queued?: boolean;
    compact?: boolean;
  };

  const { progress, queued = false, compact = false }: Props = $props();
</script>

<span class="tabular-nums">
  {queued ? $t`Waiting to start` : describeProgress(progress, $now, compact).join(" · ")}
</span>
