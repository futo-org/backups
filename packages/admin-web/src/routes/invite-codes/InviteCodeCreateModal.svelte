<script lang="ts">
  import { createInviteCode, type InviteCodeDto } from '$lib/api/fetch-client';
  import { handleError } from '$lib/utils/handle-error';
  import { Field, FormModal, Input, NumberInput } from '@immich/ui';
  import { mdiTicketOutline } from '@mdi/js';

  type Props = { onClose: (inviteCode?: InviteCodeDto) => void };

  const { onClose }: Props = $props();

  let name = $state('');
  let code = $state('');
  let maxUses = $state<number>();
  let expiresAt = $state('');

  const normalizedCode = $derived(code.trim().toUpperCase());
  const codeInvalid = $derived(normalizedCode !== '' && !/^[A-Z0-9-]{6,32}$/.test(normalizedCode));
  const uses = $derived(maxUses === undefined || Number.isNaN(maxUses) ? undefined : maxUses);
  const maxUsesInvalid = $derived(uses !== undefined && (!Number.isInteger(uses) || uses < 1));
  const expiresInvalid = $derived(expiresAt !== '' && new Date(expiresAt).getTime() <= Date.now());

  const onSubmit = async () => {
    try {
      const { inviteCode } = await createInviteCode({
        name: name.trim(),
        code: normalizedCode || undefined,
        maxUses: uses,
        expiresAt: expiresAt ? new Date(expiresAt).toISOString() : undefined,
      });
      onClose(inviteCode);
    } catch (error) {
      handleError(error, 'Failed to create the invite code');
    }
  };
</script>

<FormModal
  title="Create invite code"
  icon={mdiTicketOutline}
  submitText="Create"
  disabled={!name.trim() || name.trim().length > 100 || codeInvalid || maxUsesInvalid || expiresInvalid}
  {onClose}
  {onSubmit}
>
  <div class="flex flex-col gap-4">
    <Field
      label="Name"
      required
      description="Internal label, e.g. the event or partner it was made for. Must be unique."
    >
      <Input bind:value={name} maxlength={100} placeholder="FOSDEM 2027" />
    </Field>
    <Field
      label="Code"
      invalid={codeInvalid}
      description="6–32 letters, digits or dashes, stored upper-case. Leave empty to generate one."
    >
      <Input bind:value={code} class="font-mono uppercase" placeholder="FOSDEM-2027" />
    </Field>
    <Field label="Max uses" invalid={maxUsesInvalid} description="Leave empty for unlimited sign-ups.">
      <NumberInput bind:value={maxUses} min={1} />
    </Field>
    <Field label="Expires" invalid={expiresInvalid} description="Local time. Leave empty to never expire.">
      <Input type="datetime-local" bind:value={expiresAt} />
    </Field>
  </div>
</FormModal>
