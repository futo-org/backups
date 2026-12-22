import { toastManager } from '@immich/ui';
import { gt } from 'svelte-i18n-lingui';

export const canCopyImages = () =>
  globalThis.isSecureContext &&
  typeof navigator.clipboard?.write === 'function' &&
  typeof ClipboardItem === 'function';

export const copyImage = async (image: Blob) => {
  try {
    await navigator.clipboard.write([
      new ClipboardItem({ [image.type]: image }),
    ]);
    toastManager.success(gt`Copied to clipboard`);
  } catch {
    toastManager.danger(
      gt`Unable to copy the image to the clipboard. Save it instead.`,
    );
  }
};

export const saveImage = (image: Blob, fileName: string) => {
  const url = URL.createObjectURL(image);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(url);
};
