<script lang="ts">
  import {
    Button,
    HStack,
    Modal,
    ModalBody,
    ModalFooter,
    Stack,
    Text,
  } from "@immich/ui";
  import { useReportError } from "$lib/services/onboarding.service";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    error?: string;
    onQuit: () => void;
  };

  const { error, onQuit }: Props = $props();

  const mutation = useReportError();

  const onReportAndQuit = () =>
    mutation.mutate(undefined, { onSuccess: onQuit });
</script>

<Modal size="small" title={$t`Something went wrong`} onClose={onQuit} icon={false}>
  <ModalBody>
    <Stack>
      <Text>{$t`We ran into an error setting up backups...`}</Text>
      {#if error}
        <Text size="small" color="danger" class="font-mono whitespace-pre-wrap"
          >{error}</Text
        >
      {/if}
    </Stack>
  </ModalBody>
  <ModalFooter>
    <HStack fullWidth>
      <Button
        shape="round"
        color="secondary"
        fullWidth
        onclick={onQuit}
        disabled={mutation.isPending}>{$t`Try again`}</Button
      >
      <Button
        shape="round"
        color="danger"
        fullWidth
        onclick={onReportAndQuit}
        loading={mutation.isPending}>{$t`Report error and try again`}</Button
      >
    </HStack>
  </ModalFooter>
</Modal>
