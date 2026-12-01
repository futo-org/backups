<script lang="ts">
  import { sendTestEmail, type EmailCategory } from '$lib/api/fetch-client';
  import { handleError } from '$lib/utils/handle-error';
  import { Field, FormModal, Input } from '@immich/ui';
  import { mdiTestTube } from '@mdi/js';
  import { untrack } from 'svelte';

  type Props = {
    subject: string;
    markdown: string;
    preview: string;
    category: EmailCategory;
    defaultTo: string;
    defaultName: string;
    onClose: (sentTo?: string) => void;
  };

  const { subject, markdown, preview, category, defaultTo, defaultName, onClose }: Props = $props();

  let to = $state(untrack(() => defaultTo));
  let name = $state(untrack(() => defaultName));

  const onSubmit = async () => {
    try {
      await sendTestEmail({
        category,
        subject,
        markdown,
        to: to.trim(),
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(preview.trim() ? { preview: preview.trim() } : {}),
      });
      onClose(to.trim());
    } catch (error) {
      handleError(error, 'Failed to send the test email');
    }
  };
</script>

<FormModal
  title="Send a test email"
  icon={mdiTestTube}
  submitText="Send test"
  disabled={!to.trim()}
  {onClose}
  {onSubmit}
>
  <div class="flex flex-col gap-4">
    <Field label="Send to" required>
      <Input type="email" bind:value={to} />
    </Field>
    <Field label="Name for {'{{name}}'}" description="Leave empty to see the fallback text.">
      <Input bind:value={name} />
    </Field>
  </div>
</FormModal>
