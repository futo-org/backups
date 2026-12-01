<script lang="ts">
  import CopyButton from '$lib/components/CopyButton.svelte';
  import { Alert, BasicModal, Code, Field } from '@immich/ui';
  import { mdiKeyOutline } from '@mdi/js';

  type Props = { url: string; worm: boolean; onClose: () => void };

  const { url, worm, onClose }: Props = $props();

  const command = $derived(`restic -r '${url}' snapshots`);
</script>

<BasicModal title="Restic URL" icon={mdiKeyOutline} size="large" {onClose}>
  <div class="flex flex-col gap-4">
    <Alert color="warning" size="small" title="This is a credential">
      The URL embeds a signed token with {worm ? 'write-once' : 'full read/write'} access to this repository until it expires
      (1 day by default). Only share it over a secure channel, and do not paste it into tickets or chat.
    </Alert>
    <Field label="URL">
      <div class="flex items-start gap-2">
        <Code class="min-w-0 flex-1 break-all">{url}</Code>
        <CopyButton value={url} label="Copy restic URL" />
      </div>
    </Field>
    <Field label="Example">
      <div class="flex items-start gap-2">
        <Code class="min-w-0 flex-1 break-all">{command}</Code>
        <CopyButton value={command} label="Copy restic command" />
      </div>
    </Field>
  </div>
</BasicModal>
