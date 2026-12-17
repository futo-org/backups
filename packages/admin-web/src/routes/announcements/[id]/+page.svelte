<script lang="ts">
  import { getAnnouncement, type AdminAnnouncementDto } from '$lib/api/fetch-client';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { handleError } from '$lib/utils/handle-error';
  import { HttpError } from '@oazapfts/runtime';
  import AnnouncementEditor from '../AnnouncementEditor.svelte';
  import type { PageProps } from './$types';

  const { params }: PageProps = $props();

  let announcement = $state<AdminAnnouncementDto | null>(null);
  let notFound = $state(false);
  let failed = $state(false);

  const load = async (id: string) => {
    notFound = false;
    failed = false;
    try {
      const result = await getAnnouncement(id);
      if (id === params.id) {
        announcement = result.announcement;
      }
    } catch (error) {
      if (id !== params.id) {
        return;
      }
      if (error instanceof HttpError && (error.status === 404 || error.status === 400)) {
        notFound = true;
      } else {
        failed = true;
        handleError(error, 'Failed to load the announcement');
      }
    }
  };

  $effect(() => {
    announcement = null;
    void load(params.id);
  });
</script>

{#if announcement}
  {#key announcement.id}
    <AnnouncementEditor {announcement} />
  {/key}
{:else if notFound}
  <PageHeader title="Announcement not found" back={{ href: '/announcements', label: 'Announcements' }} />
  <EmptyState message="No announcement exists with ID {params.id}." />
{:else}
  <PageHeader title="Announcement" back={{ href: '/announcements', label: 'Announcements' }} />
  <EmptyState
    loading={!failed}
    {failed}
    onRetry={() => load(params.id)}
    message="The announcement could not be loaded."
  />
{/if}
