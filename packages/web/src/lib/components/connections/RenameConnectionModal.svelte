<script lang="ts">
  import { handleError } from "$lib/utils/handle-error";
  import {
    updateConnection,
    type ConnectionDto,
  } from "@futo-org/backups-api-client";
  import { Field, FormModal, Input, Stack } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    connection: ConnectionDto;
    onClose: (renamed?: boolean) => void;
  };

  const { connection, onClose }: Props = $props();

  // svelte-ignore state_referenced_locally
  let name = $state(connection.name);
  let busy = $state(false);

  const trimmed = $derived(name.trim());

  const onSubmit = async () => {
    busy = true;
    try {
      await updateConnection(connection.id, { name: trimmed });
      onClose(true);
    } catch (error) {
      handleError(error, $t`Unable to rename this connection.`);
    } finally {
      busy = false;
    }
  };
</script>

<FormModal
  title={$t`Rename connection`}
  size="small"
  disabled={trimmed.length === 0 ||
    trimmed === connection.name ||
    trimmed.length > 120 ||
    busy}
  {onSubmit}
  onClose={() => onClose()}
>
  <Stack gap={4}>
    <Field
      label={$t`Name`}
      description={$t`Only changes how this connection is shown here and in emails. The device keeps backing up to it.`}
    >
      <Input bind:value={name} maxlength={120} />
    </Field>
  </Stack>
</FormModal>
