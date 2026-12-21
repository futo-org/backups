<script lang="ts">
  import { handleError } from "$lib/utils/handle-error";
  import {
    updateApiToken,
    type ApiTokenDto,
  } from "@futo-org/backups-api-client";
  import { Field, FormModal, Input, Stack } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    token: ApiTokenDto;
    onClose: (renamed?: boolean) => void;
  };

  const { token, onClose }: Props = $props();

  // svelte-ignore state_referenced_locally
  let name = $state(token.name);
  let busy = $state(false);

  const trimmed = $derived(name.trim());

  const onSubmit = async () => {
    busy = true;
    try {
      await updateApiToken(token.id, { name: trimmed });
      onClose(true);
    } catch (error) {
      handleError(error, $t`Unable to rename this API token.`);
    } finally {
      busy = false;
    }
  };
</script>

<FormModal
  title={$t`Rename API token`}
  size="small"
  disabled={trimmed.length === 0 ||
    trimmed === token.name ||
    trimmed.length > 100 ||
    busy}
  {onSubmit}
  onClose={() => onClose()}
>
  <Stack gap={4}>
    <Field
      label={$t`Name`}
      description={$t`Only changes how this token is shown here. Anything using it keeps working.`}
    >
      <Input bind:value={name} maxlength={100} />
    </Field>
  </Stack>
</FormModal>
