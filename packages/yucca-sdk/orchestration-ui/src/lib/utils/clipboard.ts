import { toastManager } from '@immich/ui';
import { gt } from 'svelte-i18n-lingui';

// navigator.clipboard only exists in secure contexts, and self-hosted instances are often served over plain HTTP.
const copyWithTextarea = (text: string) => {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  // Modals trap focus, so the textarea has to live inside the open dialog to be selectable.
  const container =
    document.activeElement?.closest('[role="dialog"]') ?? document.body;
  container.append(textarea);
  textarea.select();
  try {
    return document.execCommand('copy');
  } finally {
    textarea.remove();
  }
};

const writeText = async (text: string) => {
  if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return copyWithTextarea(text);
    }
  }

  return copyWithTextarea(text);
};

export async function copyToClipboard(text: string) {
  const copied = await writeText(text).catch(() => false);
  if (copied) {
    toastManager.success(gt`Copied to clipboard`);
  } else {
    toastManager.danger(
      gt`Unable to copy to clipboard. Select the text and copy it manually.`,
    );
  }
}
