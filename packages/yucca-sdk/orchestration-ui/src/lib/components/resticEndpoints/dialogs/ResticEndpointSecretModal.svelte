<script lang="ts">
  import { modalIcon } from "$lib/host";
  import type { ResticEndpointDto } from "$lib/fetch-client";
  import { getResticEndpointUrl } from "$lib/services/resticEndpoint.service";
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
    endpoint: ResticEndpointDto;
    secret: string;
    baseUrl?: string;
    created?: boolean;
    onClose: () => void;
  };

  const { endpoint, secret, baseUrl, created = false, onClose }: Props =
    $props();

  const url = $derived(
    baseUrl ? getResticEndpointUrl(baseUrl, endpoint.name, secret) : undefined,
  );
</script>

<Modal icon={modalIcon()}
  title={$t({
    message: "Connect restic to {name}",
    values: { name: endpoint.name },
  })}
  size="large"
  {onClose}
>
  <ModalBody>
    <Stack gap={4}>
      <Alert color="warning">
        <Text class="grow"
          >{$t`This secret is shown only once. Copy it now; you can rotate it later if it is lost.`}</Text
        >
      </Alert>

      {#if url}
        <Text>{$t`Use this as the restic repository:`}</Text>
        <Stack direction="row" align="center">
          <Code class="select-all break-all">{url}</Code>
          <IconButton
            color="secondary"
            variant="outline"
            icon={mdiContentCopy}
            onclick={() => copyToClipboard(url)}
            aria-label={$t`Copy repository URL`}
          />
        </Stack>

        <Code class="block whitespace-pre-wrap break-all select-all"
          >{`export RESTIC_REPOSITORY='${url}'${created ? "\nrestic init" : ""}`}</Code
        >
      {:else}
        <Text>{$t`Endpoint name`}</Text>
        <Code class="select-all">{endpoint.name}</Code>
        <Text>{$t`Secret`}</Text>
        <Stack direction="row" align="center">
          <Code class="select-all break-all">{secret}</Code>
          <IconButton
            color="secondary"
            variant="outline"
            icon={mdiContentCopy}
            onclick={() => copyToClipboard(secret)}
            aria-label={$t`Copy secret`}
          />
        </Stack>
      {/if}

      <Text size="small" color="muted"
        >{$t`The repository password restic asks for is separate: it encrypts your data on the client and is never sent to this server or FUTO Backups.`}</Text
      >
    </Stack>
  </ModalBody>
  <ModalFooter>
    <HStack fullWidth class="justify-end">
      <Button shape="round" onclick={() => onClose()}>{$t`Done`}</Button>
    </HStack>
  </ModalFooter>
</Modal>
