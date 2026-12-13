<script lang="ts">
  import { handleError } from "$lib/utils/handle-error";
  import {
    createTicket,
    deleteConnection,
    type ConnectionDto,
  } from "@futo-org/backups-api-client";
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
  import { plural, t } from "svelte-i18n-lingui";

  type Props = {
    connection: ConnectionDto;
    onClose: (deleted?: boolean) => void;
  };

  const { connection, onClose }: Props = $props();

  let busy = $state(false);
  let confirmedInUse = $state(false);

  const ownsBackups = $derived(connection.repositoryCount > 0);
  const signedIn = $derived(connection.sessionCount > 0);
  const signsOutDevices = $derived(!ownsBackups && signedIn);
  const signsOutRunningInstance = $derived(signsOutDevices && connection.inUse);

  const onDelete = async () => {
    busy = true;
    try {
      await deleteConnection(connection.id, {
        force: signsOutDevices,
        confirmInUse: signsOutRunningInstance || undefined,
      });
      onClose(true);
    } catch (error) {
      handleError(error, $t`Unable to delete this connection.`);
    } finally {
      busy = false;
    }
  };

  const onDeleteWithBackups = async () => {
    busy = true;
    try {
      const { redirectTo } = await createTicket({
        action: "connection.delete",
        connectionId: connection.id,
      });
      globalThis.location.assign(redirectTo);
    } catch (error) {
      handleError(error, $t`Unable to delete this connection.`);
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
              one: "This connection holds # backup. Deleting the connection permanently deletes it, and you can no longer restore from it.",
              other:
                "This connection holds # backups. Deleting the connection permanently deletes them, and you can no longer restore from them.",
            })}
          </Text>
        </Alert>
        {#if signedIn}
          <Text>
            {$t`Devices signed in to this connection are signed out.`}
          </Text>
        {/if}
        <Text>
          {$t`To confirm, sign in again on the next page.`}
        </Text>
      {:else if signsOutRunningInstance}
        <Alert color="danger">
          <Text>
            {$t`This connection is in use by a running instance; deleting it will sign it out.`}
          </Text>
        </Alert>
        <Text>
          {$t`The instance stops backing up until you sign in on it again. No backup data is deleted.`}
        </Text>
        <label class="flex select-none items-center gap-3">
          <Checkbox bind:checked={confirmedInUse} />
          <Text size="small">
            {$t`Sign out the running instance and delete this connection`}
          </Text>
        </label>
      {:else if signsOutDevices}
        <Alert color="warning">
          <Text>
            {$plural(connection.sessionCount, {
              one: "A device is still signed in to this connection. Deleting the connection signs it out.",
              other:
                "# devices are still signed in to this connection. Deleting the connection signs them all out.",
            })}
          </Text>
        </Alert>
        <Text>
          {$t`A device that is still in use stops backing up until you sign in on it again. It then shows up as a new connection. No backup data is deleted.`}
        </Text>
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
      {#if ownsBackups}
        <Button color="danger" disabled={busy} onclick={onDeleteWithBackups}>
          {$t`Delete backups and connection`}
        </Button>
      {:else}
        <Button
          color="danger"
          disabled={busy || (signsOutRunningInstance && !confirmedInUse)}
          onclick={onDelete}
        >
          {signsOutDevices ? $t`Sign out and delete` : $t`Delete connection`}
        </Button>
      {/if}
      <Button variant="ghost" onclick={() => onClose()}>{$t`Cancel`}</Button>
    </HStack>
  </ModalFooter>
</Modal>
