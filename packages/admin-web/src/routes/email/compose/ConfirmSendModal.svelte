<script lang="ts">
  import { describeAudience, type Audience } from '$lib/email/audience';
  import { formatNumber } from '$lib/utils/format';
  import { Alert, Field, FormModal, Input, Text } from '@immich/ui';
  import { mdiSend } from '@mdi/js';

  type Props = { subject: string; audience: Audience; count: number; onClose: (confirmed?: boolean) => void };

  const { subject, audience, count, onClose }: Props = $props();

  const requireTyping = $derived(count >= 50);
  let typed = $state('');
</script>

<FormModal
  title="Send to {formatNumber(count)} recipient{count === 1 ? '' : 's'}?"
  icon={mdiSend}
  submitText="Send now"
  submitColor="danger"
  disabled={requireTyping && typed.trim() !== String(count)}
  {onClose}
  onSubmit={() => onClose(true)}
>
  <div class="flex flex-col gap-4">
    <div>
      <Text size="small" color="muted">Subject</Text>
      <Text fontWeight="semi-bold">{subject}</Text>
    </div>
    <div>
      <Text size="small" color="muted">Audience</Text>
      <ul class="list-disc pl-5 text-sm">
        {#each describeAudience(audience) as line (line)}
          <li>{line}</li>
        {/each}
      </ul>
    </div>
    <Alert color="warning" size="small">Emails go out immediately and cannot be recalled.</Alert>
    {#if requireTyping}
      <Field label="Type {count} to confirm">
        <Input bind:value={typed} inputmode="numeric" />
      </Field>
    {/if}
  </div>
</FormModal>
