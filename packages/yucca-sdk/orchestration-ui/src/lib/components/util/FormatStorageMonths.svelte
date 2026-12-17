<script lang="ts">
  import { BYTES_PER_MEGABYTE } from "$lib/constants";
  import { getBytesWithUnit } from "$lib/utils/format";
  import { getLocale } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    megabyteMonths: number;
  };

  const { megabyteMonths }: Props = $props();

  const [size, byteUnit] = $derived(
    getBytesWithUnit(megabyteMonths * BYTES_PER_MEGABYTE, 2),
  );

  const unit = $derived(megabyteMonths === 0 ? "MB" : byteUnit);
</script>

<span>{$t`${size.toLocaleString(getLocale())} ${unit}-months`}</span>
