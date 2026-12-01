<script lang="ts">
  import { Field, FormModal, NumberInput } from '@immich/ui';
  import { mdiAccountMultiplePlusOutline } from '@mdi/js';

  type Props = { flag: string; onClose: (count?: number) => void };

  const { flag, onClose }: Props = $props();

  let count = $state<number | undefined>(10);

  const valid = $derived(count !== undefined && Number.isInteger(count) && count >= 1 && count <= 500);
</script>

<FormModal
  title="Enable for oldest users"
  icon={mdiAccountMultiplePlusOutline}
  submitText="Continue"
  disabled={!valid}
  {onClose}
  onSubmit={() => onClose(count)}
>
  <Field
    label="How many users"
    description="Sets an override to on for {flag} on the oldest active accounts that have no override yet (max 500). Users with an explicit opt-out keep it."
  >
    <NumberInput bind:value={count} min={1} max={500} />
  </Field>
</FormModal>
