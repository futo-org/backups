<script lang="ts">
  import Suspense from "$lib/components/util/Suspense.svelte";
  import type { BackendDto } from "$lib/fetch-client";
  import {
    useBackendReferences,
    useDeleteBackend,
  } from "$lib/services/backend.service";
  import {
    Alert,
    Button,
    Field,
    HStack,
    Modal,
    ModalBody,
    ModalFooter,
    Stack,
    Switch,
    Text,
  } from "@immich/ui";
  import { plural, t } from "svelte-i18n-lingui";

  type Props = {
    backend: BackendDto;
    onClose: (deleted?: boolean) => void;
  };

  const { backend, onClose }: Props = $props();

  let deleteData = $state(false);
  let detachSchedules = $state(false);

  const query = useBackendReferences(() => backend.id);
  const mutation = useDeleteBackend();

  const references = $derived(query.data);
  const blocked = $derived(
    !references ||
      !references.removable ||
      references.immichIntegration ||
      (references.schedules.length > 0 && !detachSchedules),
  );

  const onDelete = () =>
    mutation.mutate(
      { id: backend.id, dto: { deleteData, detachSchedules } },
      { onSuccess: () => onClose(true) },
    );

  const names = (items: { name: string }[]) =>
    items.map(({ name }) => name).join(", ");
</script>

<Modal title={$t`Remove storage backend`} size="small" onClose={() => onClose()}>
  <ModalBody>
    <Suspense {query}>
      {#snippet children(references)}
        <Stack gap={4}>
          {#if !references.removable}
            <Text>
              {$t`FUTO Backups signs this server in, so it can't be removed here.`}
            </Text>
          {:else if references.immichIntegration}
            <Alert color="warning">
              <Text>
                {$t`Your Immich backup is stored here. Move it to another storage backend in the Immich backup settings first.`}
              </Text>
            </Alert>
          {:else if references.repositories.length === 0}
            <Text>
              {$t`This server will forget this storage. It holds no backups, so nothing else changes.`}
            </Text>
          {:else}
            <Text>
              {$plural(references.repositories.length, {
                one: "This server will forget this storage and the # backup it holds.",
                other:
                  "This server will forget this storage and the # backups it holds.",
              })}
            </Text>

            <Text size="small" color="muted">
              {names(references.repositories)}
            </Text>

            {#if references.schedules.length > 0}
              <Alert color="warning">
                <Stack gap={2}>
                  <Text>
                    {$t({
                      message:
                        "Still used by the backup schedules: {schedules}.",
                      values: { schedules: names(references.schedules) },
                    })}
                  </Text>
                  <Field
                    label={$t`Remove these backups from the schedules`}
                  >
                    <Switch bind:checked={detachSchedules} />
                  </Field>
                </Stack>
              </Alert>
            {/if}

            {#if references.canDeleteData}
              <Field
                label={$t`Also delete the backup data`}
                description={$t`Off by default. Only this server's settings are removed.`}
              >
                <Switch bind:checked={deleteData} />
              </Field>
            {/if}

            {#if deleteData}
              <Alert color="danger">
                <Text>
                  {$t({
                    message:
                      "The backup data in {path} will be permanently deleted. This cannot be undone.",
                    values: { path: backend.description },
                  })}
                </Text>
              </Alert>
            {:else}
              <Text>
                {$t({
                  message:
                    "The backup data stays in {path}. Add this storage again to import it later.",
                  values: { path: backend.description },
                })}
              </Text>
            {/if}
          {/if}
        </Stack>
      {/snippet}
    </Suspense>
  </ModalBody>
  <ModalFooter>
    <HStack>
      <Button
        color="danger"
        disabled={blocked || mutation.isPending}
        onclick={onDelete}
      >
        {deleteData ? $t`Delete storage and data` : $t`Remove storage`}
      </Button>
      <Button variant="ghost" onclick={() => onClose()}>{$t`Cancel`}</Button>
    </HStack>
  </ModalFooter>
</Modal>
