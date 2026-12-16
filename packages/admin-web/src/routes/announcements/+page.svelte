<script lang="ts">
  import { appOptions, isLive, severityOptions } from '$lib/announcements';
  import {
    deleteAnnouncement,
    listAnnouncements,
    listTestingGroups,
    updateAnnouncement,
    type AdminAnnouncementDto,
    type TestingGroupDto,
  } from '$lib/api/fetch-client';
  import BooleanBadge from '$lib/components/BooleanBadge.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { formatDateTime, formatRelative } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import {
    Badge,
    Button,
    IconButton,
    Link,
    modalManager,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeading,
    TableRow,
    Text,
    toastManager,
  } from '@immich/ui';
  import { mdiPencilOutline, mdiPlus, mdiTimerOffOutline, mdiTrashCanOutline } from '@mdi/js';
  import { onMount } from 'svelte';

  let announcements = $state<AdminAnnouncementDto[]>([]);
  let testingGroups = $state<TestingGroupDto[]>([]);
  let loaded = $state(false);
  let failed = $state(false);

  const load = async () => {
    failed = false;
    try {
      [{ items: announcements }, { items: testingGroups }] = await Promise.all([
        listAnnouncements(),
        listTestingGroups(),
      ]);
      loaded = true;
    } catch (error) {
      failed = !loaded;
      handleError(error, 'Failed to load announcements');
    }
  };

  onMount(load);

  const severityLabel = (severity: AdminAnnouncementDto['severity']) =>
    severityOptions.find((option) => option.value === severity)?.label ?? severity;

  const appLabel = (app: string) => appOptions.find((option) => option.value === app)?.label ?? app;

  const groupName = (id: string) => testingGroups.find((group) => group.id === id)?.name ?? 'Deleted group';

  const targeting = (announcement: AdminAnnouncementDto) => [
    ...announcement.apps.map(appLabel),
    ...announcement.connectionTypes.map((type) => `${type} connection`),
    ...announcement.featureFlags.map((flag) => `flag ${flag}`),
    ...announcement.testingGroupIds.map((id) => `group ${groupName(id)}`),
  ];

  const expire = async (announcement: AdminAnnouncementDto) => {
    const confirmed = await modalManager.showDialog({
      title: 'Expire announcement',
      prompt: `Stop showing "${announcement.title}" in every app now?`,
      confirmText: 'Expire now',
      confirmColor: 'danger',
    });
    if (!confirmed) {
      return;
    }
    try {
      await updateAnnouncement(announcement.id, { expiresAt: new Date().toISOString() });
      toastManager.success('Announcement expired');
      await load();
    } catch (error) {
      handleError(error, 'Failed to expire the announcement');
    }
  };

  const remove = async (announcement: AdminAnnouncementDto) => {
    const confirmed = await modalManager.showDialog({
      title: 'Delete announcement',
      prompt: `Delete "${announcement.title}"? This cannot be undone.`,
      confirmText: 'Delete',
      confirmColor: 'danger',
    });
    if (!confirmed) {
      return;
    }
    try {
      await deleteAnnouncement(announcement.id);
      toastManager.success('Announcement deleted');
      await load();
    } catch (error) {
      handleError(error, 'Failed to delete the announcement');
    }
  };
</script>

<PageHeader
  title="Announcements"
  description="Banners shown in the web dashboard, the Immich plugin, the standalone container and the desktop apps until they expire."
>
  {#snippet actions()}
    <Button leadingIcon={mdiPlus} href="/announcements/new">Publish</Button>
  {/snippet}
</PageHeader>

{#if announcements.length === 0}
  <EmptyState loading={!loaded && !failed} {failed} onRetry={load} message="No announcements yet." />
{:else}
  <div class="overflow-x-auto">
    <Table striped spacing="small">
      <TableHeader>
        <TableHeading>Announcement</TableHeading>
        <TableHeading>Severity</TableHeading>
        <TableHeading>Audience</TableHeading>
        <TableHeading>Dismissable</TableHeading>
        <TableHeading>Expires</TableHeading>
        <TableHeading class="w-56 shrink-0"><span class="sr-only">Actions</span></TableHeading>
      </TableHeader>
      <TableBody>
        {#each announcements as announcement (announcement.id)}
          {@const live = isLive(announcement)}
          <TableRow>
            <TableCell class="break-normal">
              <div class="flex flex-col">
                <Link href="/announcements/{announcement.id}" class="font-semibold">{announcement.title}</Link>
                <Text size="small" color="muted" class="line-clamp-2 whitespace-pre-line">{announcement.body}</Text>
              </div>
            </TableCell>
            <TableCell>
              <Badge size="small" color={announcement.severity}>{severityLabel(announcement.severity)}</Badge>
            </TableCell>
            <TableCell>
              {@const filters = targeting(announcement)}
              <div class="flex flex-wrap items-center justify-center gap-1">
                {#if filters.length === 0}
                  <Text size="small">Signed-in users</Text>
                {/if}
                {#each filters as filter, index (index)}
                  <Badge size="small" color="secondary">{filter}</Badge>
                {/each}
                {#if announcement.showSignedOut}
                  <Badge size="small" color="info">signed out too</Badge>
                {/if}
              </div>
            </TableCell>
            <TableCell><BooleanBadge value={announcement.dismissable} /></TableCell>
            <TableCell title={formatDateTime(announcement.expiresAt)}>
              {#if live}
                {formatRelative(announcement.expiresAt)}
              {:else}
                <Badge size="small" color="secondary">Expired</Badge>
              {/if}
            </TableCell>
            <TableCell class="w-56 shrink-0">
              <div class="flex items-center justify-end gap-1">
                <IconButton
                  icon={mdiPencilOutline}
                  aria-label="Edit"
                  variant="ghost"
                  color="secondary"
                  size="small"
                  href="/announcements/{announcement.id}"
                />
                {#if live}
                  <Button
                    class="whitespace-nowrap"
                    leadingIcon={mdiTimerOffOutline}
                    variant="ghost"
                    color="danger"
                    size="small"
                    onclick={() => expire(announcement)}
                  >
                    Expire now
                  </Button>
                {/if}
                <IconButton
                  icon={mdiTrashCanOutline}
                  aria-label="Delete"
                  variant="ghost"
                  color="danger"
                  size="small"
                  onclick={() => remove(announcement)}
                />
              </div>
            </TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  </div>
{/if}
