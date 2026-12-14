<script lang="ts">
  import { goto } from '$app/navigation';
  import { appOptions, isLive, severityOptions, targetsUsers, toDateTimeLocal } from '$lib/announcements';
  import {
    createAnnouncement,
    deleteAnnouncement,
    listFeatures,
    listTestingGroups,
    updateAnnouncement,
    type AdminAnnouncementDto,
    type AnnouncementApp,
    type AnnouncementSeverity,
    type FeatureFlagDefDto,
    type TestingGroupDto,
  } from '$lib/api/fetch-client';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { type ConnectionType } from '$lib/email/audience';
  import { formatDateTime } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import { ConnectionTypes } from '@common/server/connections';
  import {
    Alert,
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    Field,
    Input,
    modalManager,
    MultiSelect,
    Select,
    Switch,
    Text,
    Textarea,
    toastManager,
  } from '@immich/ui';
  import { mdiBullhornOutline, mdiContentSaveOutline, mdiDeleteOutline, mdiTimerOffOutline } from '@mdi/js';
  import { onMount, untrack } from 'svelte';
  import AnnouncementPreview from './AnnouncementPreview.svelte';

  type Props = { announcement?: AdminAnnouncementDto };

  const { announcement }: Props = $props();

  const initial = untrack(() => announcement);
  const listHref = '/announcements';

  let title = $state(initial?.title ?? '');
  let body = $state(initial?.body ?? '');
  let severity = $state<AnnouncementSeverity>(initial?.severity ?? 'info');
  let dismissable = $state(initial?.dismissable ?? true);
  let showSignedOut = $state(initial?.showSignedOut ?? false);
  let linkLabel = $state(initial?.linkLabel ?? '');
  let linkUrl = $state(initial?.linkUrl ?? '');
  let expiresAt = $state(
    toDateTimeLocal(initial ? new Date(initial.expiresAt) : new Date(Date.now() + 7 * 24 * 3_600_000)),
  );
  let apps = $state<string[]>([...(initial?.apps ?? [])]);
  let types = $state<string[]>([...(initial?.connectionTypes ?? [])]);
  let featureFlags = $state<string[]>([...(initial?.featureFlags ?? [])]);
  let testingGroupIds = $state<string[]>([...(initial?.testingGroupIds ?? [])]);
  let saving = $state(false);

  let flagRegistry = $state<FeatureFlagDefDto[]>([]);
  let testingGroups = $state<TestingGroupDto[]>([]);

  onMount(async () => {
    try {
      [{ flags: flagRegistry }, { items: testingGroups }] = await Promise.all([listFeatures(), listTestingGroups()]);
    } catch (error) {
      handleError(error, 'Failed to load feature flags and testing groups');
    }
  });

  const flagOptions = $derived(
    flagRegistry
      .filter((flag) => flag.stage !== 'retired' || featureFlags.includes(flag.key))
      .map((flag) => ({ value: flag.key, label: `${flag.key} (${flag.stage})` })),
  );

  const groupOptions = $derived([
    ...testingGroups.map((group) => ({ value: group.id, label: group.name })),
    ...testingGroupIds
      .filter((id) => !testingGroups.some((group) => group.id === id))
      .map((id) => ({ value: id, label: `Deleted group ${id.slice(0, 8)}` })),
  ]);

  const trimmedTitle = $derived(title.trim());
  const trimmedBody = $derived(body.trim());
  const trimmedLinkLabel = $derived(linkLabel.trim());
  const trimmedLinkUrl = $derived(linkUrl.trim());

  const expiresAtDate = $derived(expiresAt ? new Date(expiresAt) : undefined);
  const expiresInvalid = $derived(
    !expiresAtDate || Number.isNaN(expiresAtDate.getTime()) || (!announcement && expiresAtDate.getTime() <= Date.now()),
  );
  const linkUrlInvalid = $derived(trimmedLinkUrl !== '' && !/^https?:\/\/\S+$/i.test(trimmedLinkUrl));
  const linkIncomplete = $derived((trimmedLinkLabel === '') !== (trimmedLinkUrl === ''));
  const userTargeted = $derived(
    targetsUsers({ connectionTypes: types as ConnectionType[], featureFlags, testingGroupIds }),
  );

  const invalid = $derived(
    !trimmedTitle ||
      trimmedTitle.length > 200 ||
      !trimmedBody ||
      trimmedBody.length > 2000 ||
      trimmedLinkLabel.length > 100 ||
      expiresInvalid ||
      linkUrlInvalid ||
      linkIncomplete,
  );

  const save = async () => {
    const payload = {
      title: trimmedTitle,
      body: trimmedBody,
      severity,
      dismissable,
      showSignedOut: showSignedOut && !userTargeted,
      linkLabel: trimmedLinkLabel || null,
      linkUrl: trimmedLinkUrl || null,
      expiresAt: expiresAtDate!.toISOString(),
      apps: apps as AnnouncementApp[],
      connectionTypes: types as ConnectionType[],
      featureFlags,
      testingGroupIds,
    };
    saving = true;
    try {
      if (announcement) {
        await updateAnnouncement(announcement.id, payload);
        toastManager.success('Announcement saved');
      } else {
        await createAnnouncement(payload);
        toastManager.success('Announcement published');
      }
      await goto(listHref);
    } catch (error) {
      handleError(error, announcement ? 'Failed to save the announcement' : 'Failed to publish the announcement');
    } finally {
      saving = false;
    }
  };

  const expireNow = async (current: AdminAnnouncementDto) => {
    const confirmed = await modalManager.showDialog({
      title: 'Expire announcement',
      prompt: `Stop showing "${current.title}" in every app now?`,
      confirmText: 'Expire now',
      confirmColor: 'danger',
    });
    if (!confirmed) {
      return;
    }
    try {
      await updateAnnouncement(current.id, { expiresAt: new Date().toISOString() });
      toastManager.success('Announcement expired');
      await goto(listHref);
    } catch (error) {
      handleError(error, 'Failed to expire the announcement');
    }
  };

  const remove = async (current: AdminAnnouncementDto) => {
    const confirmed = await modalManager.showDialog({
      title: 'Delete announcement',
      prompt: `Delete "${current.title}"? This cannot be undone.`,
      confirmText: 'Delete',
      confirmColor: 'danger',
    });
    if (!confirmed) {
      return;
    }
    try {
      await deleteAnnouncement(current.id);
      toastManager.success('Announcement deleted');
      await goto(listHref);
    } catch (error) {
      handleError(error, 'Failed to delete the announcement');
    }
  };
</script>

<PageHeader
  title={announcement ? 'Edit announcement' : 'Publish announcement'}
  description={announcement
    ? `Created by ${announcement.createdBy} on ${formatDateTime(announcement.createdAt)}`
    : 'Shown as a banner in the selected apps until it expires.'}
  back={{ href: listHref, label: 'Announcements' }}
>
  {#snippet actions()}
    {#if announcement}
      {#if isLive(announcement)}
        <Button
          variant="outline"
          color="danger"
          leadingIcon={mdiTimerOffOutline}
          onclick={() => expireNow(announcement)}
        >
          Expire now
        </Button>
      {/if}
      <Button variant="outline" color="danger" leadingIcon={mdiDeleteOutline} onclick={() => remove(announcement)}>
        Delete
      </Button>
      <Button leadingIcon={mdiContentSaveOutline} onclick={save} disabled={invalid} loading={saving}>Save</Button>
    {:else}
      <Button variant="outline" color="secondary" href={listHref}>Cancel</Button>
      <Button leadingIcon={mdiBullhornOutline} onclick={save} disabled={invalid} loading={saving}>Publish</Button>
    {/if}
  {/snippet}
</PageHeader>

<div class="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
  <div class="flex flex-col gap-6">
    <Card>
      <CardHeader><CardTitle>Message</CardTitle></CardHeader>
      <CardBody>
        <div class="flex flex-col gap-4">
          <Field label="Title" required>
            <Input bind:value={title} maxlength={200} placeholder="Scheduled maintenance" />
          </Field>
          <Field label="Body" required description="Plain text. Line breaks are kept.">
            <Textarea
              bind:value={body}
              rows={4}
              maxlength={2000}
              placeholder="Backups pause on Saturday from 02:00 to 03:00 UTC."
            />
          </Field>
          <Field label="Severity">
            <Select
              options={severityOptions}
              value={severity}
              onChange={(value: string) => (severity = value as AnnouncementSeverity)}
            />
          </Field>
          <div class="grid gap-4 sm:grid-cols-2">
            <Field label="Link label" invalid={linkIncomplete} description="Optional; set both label and URL.">
              <Input bind:value={linkLabel} maxlength={100} placeholder="Status page" />
            </Field>
            <Field label="Link URL" invalid={linkUrlInvalid || linkIncomplete}>
              <Input bind:value={linkUrl} maxlength={2000} placeholder="https://status.futo.cloud" />
            </Field>
          </div>
        </div>
      </CardBody>
    </Card>

    <Card>
      <CardHeader><CardTitle>Display</CardTitle></CardHeader>
      <CardBody>
        <div class="flex flex-col gap-4">
          <Field
            label="Expires"
            required
            invalid={expiresInvalid}
            description="Local time. It stops showing everywhere at this moment."
          >
            <Input type="datetime-local" bind:value={expiresAt} />
          </Field>
          <Field label="Dismissable" description="Users can close it. Each app remembers that on its own device.">
            <Switch bind:checked={dismissable} />
          </Field>
          <Field
            label="Show to signed-out visitors"
            description={userTargeted
              ? 'Not available while it targets connection types, flags or testing groups.'
              : 'Also show it on the login page and other screens before sign-in.'}
          >
            <Switch
              checked={showSignedOut && !userTargeted}
              disabled={userTargeted}
              onCheckedChange={(checked) => (showSignedOut = checked)}
            />
          </Field>
        </div>
      </CardBody>
    </Card>

    <Card>
      <CardHeader><CardTitle>Audience</CardTitle></CardHeader>
      <CardBody>
        <div class="flex flex-col gap-4">
          <Text size="small" color="muted">Leave a filter empty to skip it. Every filter you set must match.</Text>
          <Field label="Apps" description="Empty shows it in every app.">
            <MultiSelect options={appOptions} bind:values={apps} placeholder="Every app" />
          </Field>
          <div class="grid gap-4 sm:grid-cols-2">
            <Field label="Connection types" description="Users with a connection of one of these types.">
              <MultiSelect
                options={ConnectionTypes.map((type) => ({ value: type, label: type }))}
                bind:values={types}
                placeholder="Any"
              />
            </Field>
            <Field label="Feature flags" description="Users with one of these flags on.">
              <MultiSelect options={flagOptions} bind:values={featureFlags} placeholder="Any" />
            </Field>
          </div>
          <Field label="Testing groups" description="Members of one of these groups.">
            <MultiSelect options={groupOptions} bind:values={testingGroupIds} placeholder="Any" />
          </Field>
        </div>
      </CardBody>
    </Card>
  </div>

  <div class="lg:sticky lg:top-4 lg:self-start">
    <Card>
      <CardHeader><CardTitle>Preview</CardTitle></CardHeader>
      <CardBody>
        <div class="flex flex-col gap-3">
          <AnnouncementPreview
            title={trimmedTitle}
            body={trimmedBody}
            {severity}
            {dismissable}
            linkLabel={trimmedLinkLabel || null}
            linkUrl={linkUrlInvalid ? null : trimmedLinkUrl || null}
          />
          {#if showSignedOut && !userTargeted}
            <Alert color="info" size="small">Also visible on the login page.</Alert>
          {/if}
        </div>
      </CardBody>
    </Card>
  </div>
</div>
