<script lang="ts">
  import { modalIcon } from "$lib/host";
  import type { BackupStatusType } from "$lib/components/backups/BackupStatus.svelte";
  import {
    Button,
    HStack,
    Modal,
    ModalBody,
    ModalFooter,
    Text,
  } from "@immich/ui";
  import { msg, t } from "svelte-i18n-lingui";

  type Props = {
    type: BackupStatusType;
    onClose: (confirmed: boolean) => void;
  };

  const { type, onClose }: Props = $props();

  const titles: Record<BackupStatusType, string> = {
    backup: msg`Cancel this backup?`,
    restore: msg`Cancel this restore?`,
    forget: msg`Cancel this prune?`,
  };

  const prompts: Record<BackupStatusType, string> = {
    backup: msg`Anything already uploaded will be kept and the next backup will resume from where this one stopped. No snapshot will be made until a complete backup is finished.`,
    restore: msg`The restore will stop and will need to be started again.`,
    forget: msg`Pruning will stop and will need to be started again.`,
  };

  const confirmLabels: Record<BackupStatusType, string> = {
    backup: msg`Cancel backup`,
    restore: msg`Cancel restore`,
    forget: msg`Cancel prune`,
  };

  const dismissLabels: Record<BackupStatusType, string> = {
    backup: msg`Keep backing up`,
    restore: msg`Keep restoring`,
    forget: msg`Keep pruning`,
  };
</script>

<Modal icon={modalIcon()} title={$t(titles[type])} size="small" onClose={() => onClose(false)} closeOnBackdropClick>
  <ModalBody>
    <Text>{$t(prompts[type])}</Text>
  </ModalBody>
  <ModalFooter>
    <HStack fullWidth>
      <Button
        shape="round"
        color="secondary"
        fullWidth
        onclick={() => onClose(false)}
      >
        {$t(dismissLabels[type])}
      </Button>
      <Button
        shape="round"
        color="danger"
        fullWidth
        onclick={() => onClose(true)}
      >
        {$t(confirmLabels[type])}
      </Button>
    </HStack>
  </ModalFooter>
</Modal>
