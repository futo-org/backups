<script lang="ts">
  import { modalIcon } from "$lib/host";
  import { useRollbackSnapshot } from "$lib/services/snapshot.service";
  import {
    Alert,
    Button,
    Checkbox,
    HStack,
    Modal,
    ModalBody,
    ModalFooter,
    Stack,
    Text,
  } from "@immich/ui";
  import { DateTime } from "luxon";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    repository: string;
    snapshot: string;
    time: string;
    onClose: () => void;
  };

  const { repository, snapshot, time, onClose }: Props = $props();

  const mutation = useRollbackSnapshot();

  const date = $derived(
    DateTime.fromISO(time).toLocaleString(DateTime.DATETIME_MED),
  );

  let acknowledged = $state(false);

  const onConfirm = () =>
    mutation.mutate(
      { repositoryId: repository, snapshotId: snapshot },
      { onSuccess: () => onClose() },
    );
</script>

<Modal icon={modalIcon()} title={$t`Roll back all of Immich?`} size="small" {onClose} closeOnBackdropClick>
  <ModalBody>
    <Stack gap={4}>
      <Alert
        color="danger"
        title={$t({
          message: "Everything added or changed since {date} will be lost.",
          values: { date },
        })}
      >
        {$t`Photos, albums, users and settings go back to how they were when this snapshot was taken. This cannot be undone.`}
      </Alert>

      <Stack gap={2}>
        <Text>{$t`This will:`}</Text>
        <ul class="list-disc ps-6">
          <li><Text>{$t`Restore files from the snapshot`}</Text></li>
          <li><Text>{$t`Restore the Immich database`}</Text></li>
          <li><Text>{$t`Restart the server during rollback`}</Text></li>
        </ul>
      </Stack>

      <Text color="secondary" size="small">
        {$t`To get back only some files without touching the rest of Immich, use Restore files instead.`}
      </Text>

      <label class="flex select-none items-center gap-3">
        <Checkbox bind:checked={acknowledged} />
        <Text size="small">
          {$t`I understand that changes made after this snapshot will be lost.`}
        </Text>
      </label>
    </Stack>
  </ModalBody>
  <ModalFooter>
    <HStack>
      <Button
        color="danger"
        disabled={!acknowledged}
        loading={mutation.isPending}
        onclick={onConfirm}
      >
        {$t`Roll back Immich`}
      </Button>
      <Button variant="ghost" onclick={onClose}>{$t`Cancel`}</Button>
    </HStack>
  </ModalFooter>
</Modal>
