<script lang="ts">
  import { Button, HStack, Modal, ModalBody, ModalFooter } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    onClose: (confirmed?: boolean) => void;
  };

  const { onClose }: Props = $props();
</script>

<Modal
  title={$t`Cancel subscription?`}
  size="small"
  onClose={() => onClose(false)}
  focusOnOpen
>
  <ModalBody>
    <p>
      {$t`Your subscription stays active until the end of this billing period.`}
      <strong
        >{$t`To avoid extra charges, stop and delete your backups.`}</strong
      >
    </p>
  </ModalBody>
  <ModalFooter>
    <HStack fullWidth>
      <Button
        shape="round"
        color="secondary"
        fullWidth
        onclick={() => onClose(false)}>{$t`Close`}</Button
      >
      <Button
        shape="round"
        color="danger"
        class="shrink-0 whitespace-nowrap"
        onclick={() => onClose(true)}>{$t`Cancel subscription`}</Button
      >
    </HStack>
  </ModalFooter>
</Modal>
