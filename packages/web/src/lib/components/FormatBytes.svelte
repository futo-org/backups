<script lang="ts">
  import { formatBytes } from "$lib/utils/format";

  type Props = {
    bytes: number;
  };

  const { bytes }: Props = $props();
</script>

<span>{formatBytes(bytes)}</span>
