<script lang="ts">
  import { createTestingGroupInviteLink, type TestingGroupInviteLinkDto } from '$lib/api/fetch-client';
  import { handleError } from '$lib/utils/handle-error';
  import { Field, FormModal, Input, NumberInput } from '@immich/ui';
  import { mdiLinkVariantPlus } from '@mdi/js';

  type Props = { groupId: string; onClose: (inviteLink?: TestingGroupInviteLinkDto) => void };

  const { groupId, onClose }: Props = $props();

  let label = $state('');
  let maxUses = $state<number>();
  let expiresAt = $state('');

  const uses = $derived(maxUses === undefined || Number.isNaN(maxUses) ? undefined : maxUses);
  const maxUsesInvalid = $derived(uses !== undefined && (!Number.isInteger(uses) || uses < 1));
  const expiresInvalid = $derived(expiresAt !== '' && new Date(expiresAt).getTime() <= Date.now());

  const onSubmit = async () => {
    try {
      const { inviteLink } = await createTestingGroupInviteLink(groupId, {
        label: label.trim() || undefined,
        maxUses: uses,
        expiresAt: expiresAt ? new Date(expiresAt).toISOString() : undefined,
      });
      onClose(inviteLink);
    } catch (error) {
      handleError(error, 'Failed to create the invite link');
    }
  };
</script>

<FormModal
  title="Create invite link"
  icon={mdiLinkVariantPlus}
  submitText="Create"
  disabled={label.trim().length > 100 || maxUsesInvalid || expiresInvalid}
  {onClose}
  {onSubmit}
>
  <div class="flex flex-col gap-4">
    <Field label="Label" description="Internal note, e.g. where the link is shared.">
      <Input bind:value={label} maxlength={100} placeholder="Discord #beta channel" />
    </Field>
    <Field label="Max uses" invalid={maxUsesInvalid} description="Leave empty for unlimited joins.">
      <NumberInput bind:value={maxUses} min={1} />
    </Field>
    <Field label="Expires" invalid={expiresInvalid} description="Local time. Leave empty to never expire.">
      <Input type="datetime-local" bind:value={expiresAt} />
    </Field>
  </div>
</FormModal>
