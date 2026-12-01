<script lang="ts">
  import { IconButton, toastManager } from "@immich/ui";
  import { mdiContentCopy } from "@mdi/js";

  type Props = { value: string; label?: string };

  const { value, label = "Copy" }: Props = $props();

  const copy = async () => {
    await navigator.clipboard.writeText(value);
    toastManager.success("Copied to clipboard");
  };
</script>

<IconButton
  icon={mdiContentCopy}
  aria-label={label}
  variant="ghost"
  color="secondary"
  size="small"
  onclick={copy}
/>
