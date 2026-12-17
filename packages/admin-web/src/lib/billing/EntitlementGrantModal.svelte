<script lang="ts">
  import { addBillingDomainEntitlement, addUserBillingEntitlement } from '$lib/api/fetch-client';
  import { handleError } from '$lib/utils/handle-error';
  import { Field, FormModal, HelperText, Input, Switch, Textarea } from '@immich/ui';
  import { mdiGiftOutline } from '@mdi/js';

  type Props = {
    userId?: string;
    onClose: (granted?: boolean) => void;
  };

  const { userId, onClose }: Props = $props();

  let domain = $state('');
  let forever = $state(true);
  let until = $state('');
  let reason = $state('');

  const normalizedDomain = $derived(domain.trim().toLowerCase().replace(/^@/, ''));
  const endsAt = $derived(until ? new Date(`${until}T00:00:00.000Z`) : undefined);
  const untilInvalid = $derived(
    !forever && (!endsAt || Number.isNaN(endsAt.getTime()) || endsAt.getTime() <= Date.now()),
  );
  const domainInvalid = $derived(!userId && !/^[^\s@]+\.[^\s@]+$/.test(normalizedDomain));

  const onSubmit = async () => {
    const grant = { endsAt: forever ? null : endsAt!.toISOString(), reason };
    try {
      await (userId
        ? addUserBillingEntitlement(userId, grant)
        : addBillingDomainEntitlement({ ...grant, domain: normalizedDomain }));
      onClose(true);
    } catch (error) {
      handleError(error, 'Failed to grant free storage');
    }
  };
</script>

<FormModal
  title={userId ? 'Grant free storage' : 'Grant free storage to a domain'}
  icon={mdiGiftOutline}
  submitText="Grant"
  disabled={untilInvalid || domainInvalid || !reason.trim()}
  {onClose}
  {onSubmit}
>
  <div class="flex flex-col gap-4">
    {#if !userId}
      <Field label="Domain" required invalid={domain !== '' && domainInvalid}>
        <Input bind:value={domain} placeholder="example.org" />
      </Field>
    {/if}
    <Field label="Forever" description="Otherwise storage is free until the date below.">
      <Switch bind:checked={forever} />
    </Field>
    {#if !forever}
      <Field label="Free until (UTC)" required invalid={until !== '' && untilInvalid}>
        <Input type="date" bind:value={until} />
      </Field>
    {/if}
    <HelperText>
      Storage is free from now on. An owner’s free storage covers their whole family.{userId
        ? ''
        : ' A domain rule also covers anyone who signs up with that domain later.'}
    </HelperText>
    <Field label="Reason" required description="Internal; not shown to the customer.">
      <Textarea bind:value={reason} maxlength={500} />
    </Field>
  </div>
</FormModal>
