<script lang="ts">
  import { handleError } from "$lib/utils/handle-error";
  import {
    deleteConnection,
    type ConnectionDto,
  } from "@futo-org/backups-api-client";
  import {
    Alert,
    Button,
    HStack,
    Modal,
    ModalBody,
    ModalFooter,
    Stack,
    Text,
  } from "@immich/ui";
  import { plural, t } from "svelte-i18n-lingui";

  type Props = {
    connection: ConnectionDto;
    onClose: (deleted?: boolean) => void;
  };

  const { connection, onClose }: Props = $props();

  let busy = $state(false);

  const ownsBackups = $derived(connection.repositoryCount > 0);
  const signedIn = $derived(connection.sessionCount > 0);

  const onDelete = async () => {
    busy = true;
    try {
      await deleteConnection(connection.id);
      onClose(true);
    } catch (error) {
      handleError(error, $t`Unable to delete this connection.`);
    } finally {
      busy = false;
    }
  };
</script>

<Modal title={$t`Delete connection`} size="small" onClose={() => onClose()}>
  <ModalBody>
    <Stack gap={4}>
      {#if ownsBackups}
        <Alert color="warning">
          <Text>
            {$plural(connection.repositoryCount, {
              one: "This connection still holds # backup. Delete it from the device that made it first.",
              other:
                "This connection still holds # backups. Delete them from the device that made them first.",
            })}
          </Text>
        </Alert>
      {:else if signedIn}
        <Alert color="warning">
          <Text>
            {$t`A device is still signed in to this connection. Sign out on that device, or remove the backup from its FUTO Backups app, then try again.`}
          </Text>
        </Alert>
      {:else}
        <Text>
          {$t({
            message: 'Delete "{name}" from your account?',
            values: { name: connection.name },
          })}
        </Text>
        <Text>
          {$t`It holds no backups, so no backup data is deleted. If this device connects again, it shows up as a new connection.`}
        </Text>
      {/if}
    </Stack>
  </ModalBody>
  <ModalFooter>
    <HStack>
      <Button
        color="danger"
        disabled={ownsBackups || signedIn || busy}
        onclick={onDelete}
      >
        {$t`Delete connection`}
      </Button>
      <Button variant="ghost" onclick={() => onClose()}>{$t`Cancel`}</Button>
    </HStack>
  </ModalFooter>
</Modal>
