<script lang="ts">
  import { modalIcon } from "$lib/host";
  import {
    Button,
    HStack,
    Modal,
    ModalBody,
    ModalFooter,
    Text,
  } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    onClose: (confirmed: boolean) => void;
  };

  const { onClose }: Props = $props();
</script>

<Modal icon={modalIcon()}
  title={$t`Repository no longer on FUTO Backups`}
  size="small"
  onClose={() => onClose(false)}
  closeOnBackdropClick
>
  <ModalBody>
    <Text>
      {$t`This repository no longer exists on FUTO Backups. Remove it from this machine? Local settings (paths, schedules) will be removed; no backup data is affected.`}
    </Text>
  </ModalBody>
  <ModalFooter>
    <HStack fullWidth>
      <Button
        shape="round"
        color="secondary"
        fullWidth
        onclick={() => onClose(false)}
      >
        {$t`Cancel`}
      </Button>
      <Button
        shape="round"
        color="danger"
        fullWidth
        onclick={() => onClose(true)}
      >
        {$t`Remove from this machine`}
      </Button>
    </HStack>
  </ModalFooter>
</Modal>
