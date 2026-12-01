<script lang="ts">
  import { addEmailSuppression, type EmailSuppressionDto } from '$lib/api/fetch-client';
  import { handleError } from '$lib/utils/handle-error';
  import { Field, FormModal, Input, Select } from '@immich/ui';
  import { mdiEmailOffOutline } from '@mdi/js';

  type Reason = EmailSuppressionDto['reason'];
  type Props = { onClose: (suppression?: EmailSuppressionDto) => void };

  const { onClose }: Props = $props();

  let email = $state('');
  let reason = $state<Reason>('unsubscribed');
  let detail = $state('');

  const reasons: Array<{ value: Reason; label: string }> = [
    { value: 'unsubscribed', label: 'Unsubscribed: no marketing email' },
    { value: 'complained', label: 'Complained: no marketing email' },
    { value: 'bounced', label: 'Bounced: no email at all' },
  ];

  const onSubmit = async () => {
    try {
      const { suppression } = await addEmailSuppression({
        email: email.trim(),
        reason,
        ...(detail.trim() ? { detail: detail.trim() } : {}),
      });
      onClose(suppression);
    } catch (error) {
      handleError(error, 'Failed to add the suppression');
    }
  };
</script>

<FormModal
  title="Suppress an address"
  icon={mdiEmailOffOutline}
  submitText="Suppress"
  disabled={!email.trim()}
  {onClose}
  {onSubmit}
>
  <div class="flex flex-col gap-4">
    <Field label="Email" required>
      <Input type="email" bind:value={email} placeholder="someone@example.com" />
    </Field>
    <Field label="Reason">
      <Select options={reasons} bind:value={reason} />
    </Field>
    <Field label="Note" description="Optional, e.g. the support ticket that asked for it.">
      <Input bind:value={detail} maxlength={500} />
    </Field>
  </div>
</FormModal>
