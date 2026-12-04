import { sdk } from '$lib';
import { handleError } from '$lib/utils/handle-error';
import { gt } from 'svelte-i18n-lingui';

export const getFileListing = (path?: string) =>
  sdk.futoBackupsGetFileListing({ path });

export const handleGetFileListing = async (path?: string) => {
  try {
    return await getFileListing(path);
  } catch (error) {
    handleError(error, gt`Failed to load directory listing`);
    throw error;
  }
};
