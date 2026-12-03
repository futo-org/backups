<script lang="ts">
  import type { BackupStatusState } from "$lib/components/backups/BackupStatus.svelte";
  import { CloseButton, Heading, HStack } from "@immich/ui";

  type Props = {
    title: string;
    state: BackupStatusState;
    onClose: () => void;
  };

  const { title, state: backupState, onClose }: Props = $props();

  const titleColor = $derived(
    backupState === "complete"
      ? "success"
      : backupState === "warned" ||
          backupState === "cancelled" ||
          backupState === "interrupted"
        ? "warning"
        : backupState === "failed"
          ? "danger"
          : "primary",
  );
</script>

<HStack fullWidth gap={2} class="items-center justify-between">
  <Heading tag="h2" size="medium" color={titleColor} fontWeight="bold"
    >{title}</Heading
  >
  <CloseButton class="-me-2" onclick={onClose} />
</HStack>
