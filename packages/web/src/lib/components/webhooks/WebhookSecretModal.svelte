<script lang="ts">
  import {
    Alert,
    Button,
    Code,
    HStack,
    IconButton,
    Link,
    Modal,
    ModalBody,
    ModalFooter,
    Stack,
    Text,
    toastManager,
  } from "@immich/ui";
  import { mdiContentCopy } from "@mdi/js";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    secret: string;
    rotated?: boolean;
    onClose: () => void;
  };

  const { secret, rotated = false, onClose }: Props = $props();

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      toastManager.success($t`Copied to clipboard`);
    } catch {
      toastManager.danger(
        $t`Unable to copy to clipboard. Select the secret and copy it manually.`,
      );
    }
  };
</script>

<Modal title={$t`Webhook signing secret`} size="large" {onClose}>
  <ModalBody>
    <Stack gap={4}>
      <Alert
        color="warning"
        title={$t`This secret is shown only once. Copy it now; if it is lost, rotate it to get a new one.`}
      />

      <Stack direction="row" align="center">
        <Code class="select-all break-all">{secret}</Code>
        <IconButton
          color="secondary"
          variant="outline"
          icon={mdiContentCopy}
          onclick={copy}
          aria-label={$t`Copy signing secret`}
        />
      </Stack>

      <Text
        >{$t`Every request carries webhook-id, webhook-timestamp and webhook-signature headers. Verify them with this secret using any Standard Webhooks library.`}
        <Link href="https://www.standardwebhooks.com" target="_blank"
          >standardwebhooks.com</Link
        ></Text
      >

      {#if rotated}
        <Text color="muted"
          >{$t`For the next 24 hours, requests are signed with both the old and the new secret, so you can update your receiver without missing events.`}</Text
        >
      {/if}
    </Stack>
  </ModalBody>
  <ModalFooter>
    <HStack fullWidth class="justify-end">
      <Button shape="round" onclick={() => onClose()}>{$t`Done`}</Button>
    </HStack>
  </ModalFooter>
</Modal>
