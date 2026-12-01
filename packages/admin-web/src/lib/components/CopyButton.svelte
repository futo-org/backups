<script lang="ts">
  import { handleError } from '$lib/utils/handle-error';
  import { IconButton, toastManager } from '@immich/ui';
  import { mdiContentCopy } from '@mdi/js';

  type Props = { value: string; label?: string };

  const { value, label = 'Copy' }: Props = $props();

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toastManager.success('Copied to clipboard');
    } catch (error) {
      handleError(error, 'Could not copy to the clipboard; check the browser permission');
    }
  };
</script>

<IconButton icon={mdiContentCopy} aria-label={label} variant="ghost" color="secondary" size="small" onclick={copy} />
