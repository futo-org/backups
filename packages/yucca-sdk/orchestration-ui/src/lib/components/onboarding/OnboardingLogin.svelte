<script lang="ts">
  import DeviceFlowAction from "$lib/components/util/DeviceFlowAction.svelte";
  import DeviceFlowCode from "$lib/components/util/DeviceFlowCode.svelte";
  import { createDeviceFlow } from "$lib/services/deviceFlow.service.svelte";
  import { useCreateSession } from "$lib/services/session.service";
  import {
    Button,
    HStack,
    Modal,
    ModalBody,
    ModalFooter,
    ModalHeader,
    Stack,
    Text,
  } from "@immich/ui";
  import { onDestroy } from "svelte";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    onAuthenticated: () => void;
  };

  const { onAuthenticated }: Props = $props();

  const session = useCreateSession();

  const flow = createDeviceFlow("session", {
    createSession: (token) => session.mutateAsync(token),
    onComplete: () => onAuthenticated(),
  });

  onDestroy(flow.stop);
</script>

<Modal icon={false} closeOnEsc={false}>
  <ModalHeader>
    <Text class="text-dark/90 text-lg font-semibold"
      >{$t`Log in to FUTO Backups`}</Text
    >
  </ModalHeader>
  <ModalBody>
    {#if flow.state.userCode}
      <DeviceFlowCode {flow} />
    {:else}
      <Stack gap={4}>
        <Text>
          {$t`This instance is connected to a FUTO Backups account. Log in with that account to manage it.`}
        </Text>
      </Stack>

      <div role="alert">
        {#if flow.state.error}
          <Text color="danger" class="mt-4">{flow.state.error}</Text>
        {/if}
      </div>
    {/if}
  </ModalBody>
  <ModalFooter>
    <HStack fullWidth>
      {#if flow.state.userCode}
        <DeviceFlowAction {flow} />
      {:else}
        <Button
          shape="round"
          fullWidth
          loading={flow.state.pending}
          onclick={flow.start}>{$t`Log in with FUTO Backups`}</Button
        >
      {/if}
    </HStack>
  </ModalFooter>
</Modal>
