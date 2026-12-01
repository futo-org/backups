<script lang="ts">
  import {
    addAllowlistEntry,
    type AllowlistEntryDto,
  } from "$lib/api/fetch-client";
  import { handleError } from "$lib/utils/handle-error";
  import { Field, FormModal, Input, Switch } from "@immich/ui";
  import { mdiAccountPlusOutline } from "@mdi/js";

  type Props = { onClose: (entry?: AllowlistEntryDto) => void };

  const { onClose }: Props = $props();

  let email = $state("");
  let staged = $state(false);

  const onSubmit = async () => {
    try {
      const { entry } = await addAllowlistEntry({
        email: email.trim(),
        staged,
      });
      onClose(entry);
    } catch (error) {
      handleError(error, "Failed to add the allowlist entry");
    }
  };
</script>

<FormModal
  title="Add to allowlist"
  icon={mdiAccountPlusOutline}
  submitText="Add"
  disabled={!email.trim()}
  {onClose}
  {onSubmit}
>
  <div class="flex flex-col gap-4">
    <Field label="Email" required>
      <Input type="email" bind:value={email} placeholder="user@example.com" />
    </Field>
    <Field
      label="Staged"
      description="Reserve a spot without allowing sign-in yet; invite later in a batch."
    >
      <Switch bind:checked={staged} />
    </Field>
  </div>
</FormModal>
