import type { PageLoad } from './$types';
import {
  getFamilyInvitePreview,
  type FamilyInvitePreviewDto,
} from '@futo-org/backups-api-client';

export const load: PageLoad = async ({ url, fetch }) => {
  const token = url.searchParams.get('token') ?? '';

  let invite: FamilyInvitePreviewDto | null = null;
  if (token) {
    try {
      invite = await getFamilyInvitePreview(token, { fetch });
    } catch (error) {
      if ((error as { status?: number }).status !== 404) {
        throw error;
      }
    }
  }

  return { token, invite };
};
