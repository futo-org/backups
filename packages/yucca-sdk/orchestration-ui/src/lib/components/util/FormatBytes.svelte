<script lang="ts">
  import { formatBytes } from "$lib/utils/format";
  import { getLocale } from "@immich/ui";

  type Props = {
    bytes: number;
  };

  const { bytes }: Props = $props();

  const value = $derived(formatBytes(bytes, getLocale()));
</script>

<span>{value}</span>
