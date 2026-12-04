<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import {
    deleteEmailCampaign,
    getEmailCampaign,
    listEmailCampaignRecipients,
    retryEmailCampaign,
    unscheduleEmailCampaign,
    type EmailCampaignDto,
    type EmailCampaignRecipientDto,
  } from '$lib/api/fetch-client';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import LoadMore from '$lib/components/LoadMore.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { describeAudience, emptyAudience, type Audience } from '$lib/email/audience';
  import CampaignStatusBadge from '$lib/email/CampaignStatusBadge.svelte';
  import CategoryBadge from '$lib/email/CategoryBadge.svelte';
  import EmailPreview from '$lib/email/EmailPreview.svelte';
  import { CursorList } from '$lib/utils/cursor-list.svelte';
  import { formatDateTime, formatNumber, formatRelative } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import {
    Alert,
    Badge,
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    Link,
    LoadingSpinner,
    modalManager,
    ProgressBar,
    Select,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeading,
    TableRow,
    Text,
    toastManager,
  } from '@immich/ui';
  import { mdiContentDuplicate, mdiDeleteOutline, mdiPencilOutline, mdiRefresh } from '@mdi/js';
  import { untrack } from 'svelte';

  type StatusFilter = 'all' | EmailCampaignRecipientDto['status'];

  const id = $derived(page.params.id!);

  let campaign = $state<EmailCampaignDto | null>(null);
  let notFound = $state(false);
  let retrying = $state(false);
  let busy = $state(false);
  let filter = $state<StatusFilter>('all');

  const recipients = $derived(
    new CursorList<EmailCampaignRecipientDto>(
      (cursor) =>
        listEmailCampaignRecipients(id, { cursor, limit: '100', ...(filter === 'all' ? {} : { status: filter }) }),
      'Failed to load recipients',
    ),
  );

  let failed = $state(false);

  const load = async (requested: string) => {
    try {
      const result = (await getEmailCampaign(requested)).campaign;
      if (requested === id) {
        campaign = result;
        failed = false;
      }
    } catch (error) {
      if (requested !== id) {
        return;
      }
      if ((error as { status?: number }).status === 404) {
        notFound = true;
      } else {
        failed = campaign === null;
        handleError(error, 'Failed to load the campaign');
      }
    }
  };

  $effect(() => {
    const requested = id;
    untrack(() => {
      campaign = null;
      notFound = false;
      failed = false;
      void load(requested);
    });
  });

  $effect(() => {
    void recipients.reload();
  });

  $effect(() => {
    if (campaign?.status !== 'sending') {
      return;
    }
    const timer = setInterval(() => void load(id), 2000);
    return () => clearInterval(timer);
  });

  let lastStatus: EmailCampaignDto['status'] | undefined;
  $effect(() => {
    const status = campaign?.status;
    const previous = lastStatus;
    lastStatus = status;
    if (previous !== undefined && status !== undefined && previous !== status) {
      untrack(() => void recipients.reload());
    }
  });

  const done = $derived(campaign ? campaign.sentCount + campaign.failedCount + campaign.suppressedCount : 0);
  const progress = $derived(campaign && campaign.recipientCount > 0 ? done / campaign.recipientCount : 0);
  const audienceLines = $derived(
    campaign ? describeAudience({ ...emptyAudience(), ...campaign.audience } as Audience) : [],
  );
  const canRetry = $derived(
    campaign !== null &&
      (campaign.status === 'interrupted' || campaign.status === 'partial') &&
      (campaign.pendingCount > 0 || campaign.failedCount > 0),
  );
  const backTab = $derived(campaign?.status === 'scheduled' ? 'scheduled' : 'dispatched');

  const retry = async () => {
    retrying = true;
    try {
      campaign = (await retryEmailCampaign(id)).campaign;
      toastManager.success('Resending to the remaining recipients');
    } catch (error) {
      handleError(error, 'Failed to retry the campaign');
    } finally {
      retrying = false;
    }
  };

  const statusColor = { pending: 'secondary', sent: 'success', failed: 'danger', suppressed: 'warning' } as const;

  $effect(() => {
    if (campaign?.status === 'draft') {
      void goto(`/email/compose?draft=${campaign.id}`, { replaceState: true });
    }
  });

  $effect(() => {
    if (campaign?.status !== 'scheduled') {
      return;
    }
    const timer = setInterval(() => void load(id), 15_000);
    return () => clearInterval(timer);
  });

  const unschedule = async () => {
    const confirmed = await modalManager.showDialog({
      title: 'Unschedule campaign',
      prompt: 'Move this campaign back to drafts? Its recipients are recalculated when you send it again.',
      confirmText: 'Unschedule',
    });
    if (!confirmed) {
      return;
    }
    busy = true;
    try {
      await unscheduleEmailCampaign(id);
      toastManager.success('Moved back to drafts');
      await goto(`/email/compose?draft=${id}`);
    } catch (error) {
      handleError(error, 'Failed to unschedule the campaign');
    } finally {
      busy = false;
    }
  };

  const cancel = async () => {
    const confirmed = await modalManager.showDialog({
      title: 'Cancel campaign',
      prompt: 'Delete this scheduled campaign? Nothing has been sent and this cannot be undone.',
      confirmText: 'Delete',
      confirmColor: 'danger',
    });
    if (!confirmed) {
      return;
    }
    busy = true;
    try {
      await deleteEmailCampaign(id);
      toastManager.success('Scheduled campaign deleted');
      await goto('/email/campaigns?stage=scheduled');
    } catch (error) {
      handleError(error, 'Failed to delete the campaign');
    } finally {
      busy = false;
    }
  };
</script>

{#if notFound}
  <PageHeader title="Campaign not found" back={{ href: '/email/campaigns', label: 'Email campaigns' }} />
  <EmptyState message="This campaign does not exist." />
{:else if failed}
  <PageHeader title="Email campaign" back={{ href: '/email/campaigns', label: 'Email campaigns' }} />
  <EmptyState failed onRetry={() => load(id)} message="" />
{:else if !campaign}
  <div class="flex justify-center p-12"><LoadingSpinner /></div>
{:else}
  <PageHeader title={campaign.subject} back={{ href: `/email/campaigns?stage=${backTab}`, label: 'Email campaigns' }}>
    {#snippet actions()}
      {#if campaign!.status === 'scheduled'}
        <Button variant="outline" leadingIcon={mdiPencilOutline} disabled={busy} onclick={unschedule}>
          Unschedule &amp; edit
        </Button>
        <Button variant="outline" color="danger" leadingIcon={mdiDeleteOutline} disabled={busy} onclick={cancel}>
          Cancel
        </Button>
      {/if}
      <Button href="/email/compose?from={campaign!.id}" variant="outline" leadingIcon={mdiContentDuplicate}>
        Duplicate
      </Button>
      {#if canRetry}
        <Button leadingIcon={mdiRefresh} loading={retrying} onclick={retry}>
          {campaign!.status === 'interrupted' ? 'Resume sending' : 'Retry failed'}
        </Button>
      {/if}
    {/snippet}
  </PageHeader>

  <div class="flex flex-col gap-6">
    {#if campaign.status === 'scheduled'}
      <Alert color="info" title="Scheduled for {formatDateTime(campaign.scheduledAt)}">
        Sends {formatRelative(campaign.scheduledAt)} to the {formatNumber(campaign.recipientCount)} recipients fixed when
        it was scheduled{campaign.category === 'marketing' ? ', minus anyone who unsubscribes before then' : ''}.
      </Alert>
    {/if}
    {#if campaign.status === 'interrupted'}
      <Alert color="warning" title="Sending was interrupted">
        The service stopped before every email went out. Resume to send to the {formatNumber(campaign.pendingCount)} pending
        recipients.
      </Alert>
    {/if}

    <Card>
      <CardBody>
        <div class="grid gap-6 md:grid-cols-[1fr_auto]">
          <div class="flex flex-col gap-3">
            <div class="flex flex-wrap items-center gap-3">
              <CampaignStatusBadge status={campaign.status} />
              <CategoryBadge category={campaign.category} />
              <Text size="small" color="muted">
                {formatNumber(done)} / {formatNumber(campaign.recipientCount)} processed
              </Text>
            </div>
            <ProgressBar {progress} stop={false} />
            <div class="grid grid-cols-2 gap-4 text-center sm:grid-cols-4">
              <div>
                <Text size="giant" fontWeight="bold">{formatNumber(campaign.sentCount)}</Text>
                <Text size="small" color="muted">Sent</Text>
              </div>
              <div>
                <Text size="giant" fontWeight="bold" color={campaign.failedCount > 0 ? 'danger' : undefined}>
                  {formatNumber(campaign.failedCount)}
                </Text>
                <Text size="small" color="muted">Failed</Text>
              </div>
              <div>
                <Text size="giant" fontWeight="bold">{formatNumber(campaign.pendingCount)}</Text>
                <Text size="small" color="muted">Pending</Text>
              </div>
              <div>
                <Text size="giant" fontWeight="bold">{formatNumber(campaign.suppressedCount)}</Text>
                <Text size="small" color="muted">Suppressed</Text>
              </div>
            </div>
          </div>
          <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm md:min-w-64">
            <dt class="text-muted">Sent by</dt>
            <dd class="break-all">{campaign.createdBy}</dd>
            <dt class="text-muted">Created</dt>
            <dd title={formatDateTime(campaign.createdAt)}>{formatRelative(campaign.createdAt)}</dd>
            {#if campaign.scheduledAt}
              <dt class="text-muted">Scheduled</dt>
              <dd title={formatRelative(campaign.scheduledAt)}>{formatDateTime(campaign.scheduledAt)}</dd>
            {/if}
            <dt class="text-muted">Started</dt>
            <dd title={formatDateTime(campaign.startedAt)}>{formatRelative(campaign.startedAt)}</dd>
            <dt class="text-muted">Completed</dt>
            <dd title={formatDateTime(campaign.completedAt)}>{formatRelative(campaign.completedAt)}</dd>
            <dt class="text-muted">Audience</dt>
            <dd>
              <ul>
                {#each audienceLines as line (line)}<li>{line}</li>{/each}
              </ul>
            </dd>
          </dl>
        </div>
      </CardBody>
    </Card>

    <div class="grid gap-6 xl:grid-cols-2">
      <Card>
        <CardHeader><CardTitle>Message</CardTitle></CardHeader>
        <CardBody>
          <EmailPreview
            subject={campaign.subject}
            markdown={campaign.markdown}
            preview={campaign.preview ?? ''}
            category={campaign.category}
            debounceMs={0}
          />
        </CardBody>
      </Card>

      <Card>
        <CardHeader>
          <div class="flex items-center justify-between gap-2">
            <CardTitle>Recipients</CardTitle>
            <div class="w-40">
              <Select
                size="small"
                options={[
                  { value: 'all', label: 'All' },
                  { value: 'sent', label: 'Sent' },
                  { value: 'failed', label: 'Failed' },
                  { value: 'pending', label: 'Pending' },
                  { value: 'suppressed', label: 'Suppressed' },
                ]}
                bind:value={filter}
              />
            </div>
          </div>
        </CardHeader>
        <CardBody>
          {#if recipients.items.length === 0}
            <EmptyState
              loading={recipients.pending}
              failed={recipients.failed}
              onRetry={() => recipients.reload()}
              message="No recipients match."
            />
          {:else}
            <div class="overflow-x-auto">
              <Table striped spacing="small">
                <TableHeader>
                  <TableHeading>Email</TableHeading>
                  <TableHeading>Status</TableHeading>
                  <TableHeading>Detail</TableHeading>
                </TableHeader>
                <TableBody>
                  {#each recipients.items as recipient (recipient.id)}
                    <TableRow>
                      <TableCell class="break-all">
                        {#if recipient.userId}
                          <Link href="/users/{recipient.userId}">{recipient.email}</Link>
                        {:else}
                          {recipient.email}
                        {/if}
                      </TableCell>
                      <TableCell
                        ><Badge size="small" color={statusColor[recipient.status]}>{recipient.status}</Badge></TableCell
                      >
                      <TableCell class="text-sm break-words">
                        {#if recipient.error}
                          <span class="text-danger">{recipient.error}</span>
                        {:else}
                          <span title={formatDateTime(recipient.sentAt)}>{formatRelative(recipient.sentAt)}</span>
                        {/if}
                      </TableCell>
                    </TableRow>
                  {/each}
                </TableBody>
              </Table>
            </div>
            <LoadMore hasMore={recipients.hasMore} loading={recipients.loading} onclick={() => recipients.more()} />
          {/if}
        </CardBody>
      </Card>
    </div>
  </div>
{/if}
