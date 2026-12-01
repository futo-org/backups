<script lang="ts">
  import { setUserFeature, type FeatureOverrideDto } from '$lib/api/fetch-client';
  import { handleError } from '$lib/utils/handle-error';
  import { Field, FormModal, Input, Switch } from '@immich/ui';
  import { mdiFlagOutline } from '@mdi/js';
  import { untrack } from 'svelte';

  type Props = {
    userId: string;
    flag: string;
    description?: string;
    value: boolean;
    reason: string;
    onClose: (override?: FeatureOverrideDto) => void;
  };

  const { userId, flag, description, value: initialValue, reason: initialReason, onClose }: Props = $props();

  let value = $state(untrack(() => initialValue));
  let reason = $state(untrack(() => initialReason));

  const onSubmit = async () => {
    try {
      const trimmed = reason.trim();
      const override = await setUserFeature(userId, flag, {
        value,
        ...(trimmed && { reason: trimmed }),
      });
      onClose(override);
    } catch (error) {
      handleError(error, 'Failed to set the override');
    }
  };
</script>

<FormModal title="Override {flag}" icon={mdiFlagOutline} submitText="Save" {onClose} {onSubmit}>
  <div class="flex flex-col gap-4">
    <Field label="Enabled" {description}>
      <Switch bind:checked={value} />
    </Field>
    <Field label="Reason" description="Optional; shown alongside the override.">
      <Input bind:value={reason} placeholder="e.g. beta tester" />
    </Field>
  </div>
</FormModal>
