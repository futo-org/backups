<script lang="ts">
  import { modalIcon } from "$lib/host";
  import { copyToClipboard } from "$lib/utils/clipboard";
  import {
    Alert,
    Button,
    Code,
    HStack,
    IconButton,
    Modal,
    ModalBody,
    ModalFooter,
    Stack,
    Text,
  } from "@immich/ui";
  import { mdiContentCopy } from "@mdi/js";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    secret: string;
    onClose: () => void;
  };

  const { secret, onClose }: Props = $props();

  const example = $derived(
    `curl -X POST ${window.location.origin}/api/futo-backups/restic-endpoint \\\n  -H 'Authorization: Bearer ${secret}' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"name": "laptop"}'`,
  );
</script>

<Modal icon={modalIcon()} title={$t`Your new API key`} size="large" {onClose}>
  <ModalBody>
    <Stack gap={4}>
      <Alert color="warning">
        <Text class="grow"
          >{$t`This key is shown only once. Copy it now; if it is lost, revoke it and create another.`}</Text
        >
      </Alert>

      <Stack direction="row" align="center">
        <Code class="select-all break-all">{secret}</Code>
        <IconButton
          color="secondary"
          variant="outline"
          icon={mdiContentCopy}
          onclick={() => copyToClipboard(secret)}
          aria-label={$t`Copy API key`}
        />
      </Stack>

      <Text>{$t`Send it as a bearer token. For example, to create a restic endpoint:`}</Text>
      <Code class="block whitespace-pre-wrap break-all select-all">{example}</Code>
    </Stack>
  </ModalBody>
  <ModalFooter>
    <HStack fullWidth class="justify-end">
      <Button shape="round" onclick={() => onClose()}>{$t`Done`}</Button>
    </HStack>
  </ModalFooter>
</Modal>
