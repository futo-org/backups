<script lang="ts">
  import { Badge } from "@immich/ui";

  type Props = { value: boolean; yes?: string; no?: string };

  const { value, yes = "Yes", no = "No" }: Props = $props();
</script>

<Badge size="small" color={value ? "success" : "secondary"}
  >{value ? yes : no}</Badge
>
