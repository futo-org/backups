<script lang="ts">
  import { deleteUserAccount, type UserDto } from '$lib/api/fetch-client';
  import { handleError } from '$lib/utils/handle-error';
  import { Field, FormModal, Switch, Text, Textarea } from '@immich/ui';
  import { mdiDeleteForeverOutline } from '@mdi/js';

  type Props = {
    user: UserDto;
    onClose: (isDone?: boolean) => void;
  };

  const { user, onClose }: Props = $props();

  let reason = $state('');
  let deleteFromAuthProvider = $state(false);

  const onSubmit = async () => {
    try {
      await deleteUserAccount(user.id, { reason, deleteFromAuthProvider });
      onClose(true);
    } catch (error) {
      handleError(error, 'Failed to delete the account');
    }
  };
</script>

<FormModal
  title="Delete account and all data"
  icon={mdiDeleteForeverOutline}
  submitText="Delete account"
  submitColor="danger"
  disabled={!reason.trim()}
  {onClose}
  {onSubmit}
>
  <div class="flex flex-col gap-4">
    <Text size="small">
      {user.email} will be disabled and signed out, and any open subscription will end immediately. Every repository and backup
      will be permanently purged once the deletion delay has passed (at least a day by default), then the account will be
      removed. This cannot be undone.
    </Text>
    <Field
      label="Also delete from auth provider"
      description="Deletes their Clerk account so they cannot sign in again."
    >
      <Switch bind:checked={deleteFromAuthProvider} />
    </Field>
    <Field label="Reason" required>
      <Textarea bind:value={reason} maxlength={500} />
    </Field>
  </div>
</FormModal>
