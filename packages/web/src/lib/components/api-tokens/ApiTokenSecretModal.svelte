<script lang="ts">
  import { defaults } from "@futo-org/backups-api-client";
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
    toastManager,
  } from "@immich/ui";
  import { mdiContentCopy } from "@mdi/js";
  import { t } from "svelte-i18n-lingui";
  import { examplePath } from "./api-token-scopes";

  type Props = {
    secret: string;
    scopes: string[];
    onClose: () => void;
  };

  const { secret, scopes, onClose }: Props = $props();

  const path = $derived(examplePath(scopes));
  const example = $derived(
    path &&
      `curl ${new URL(`${defaults.baseUrl}api/${path}`, globalThis.location.origin).href} \\\n  -H 'Authorization: Bearer ${secret}'`,
  );

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      toastManager.success($t`Copied to clipboard`);
    } catch {
      toastManager.danger(
        $t`Unable to copy to clipboard. Select the token and copy it manually.`,
      );
    }
  };
</script>

<Modal title={$t`Your new API token`} size="large" {onClose}>
  <ModalBody>
    <Stack gap={4}>
      <Alert
        color="warning"
        title={$t`This token is shown only once. Copy it now; if it is lost, revoke it and create another.`}
      />

      <Stack direction="row" align="center">
        <Code class="select-all break-all">{secret}</Code>
        <IconButton
          color="secondary"
          variant="outline"
          icon={mdiContentCopy}
          onclick={copy}
          aria-label={$t`Copy API token`}
        />
      </Stack>

      {#if example}
        <Text>{$t`Send it as a bearer token. For example:`}</Text>
        <Code class="block whitespace-pre-wrap break-all select-all"
          >{example}</Code
        >
      {:else}
        <Text>{$t`Send it as a bearer token in the Authorization header.`}</Text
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
