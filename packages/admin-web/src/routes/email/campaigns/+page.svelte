<script lang="ts">
  import { page } from '$app/state';
  import { getEmailCampaign, listEmailCampaigns, type EmailCampaignDto } from '$lib/api/fetch-client';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import LoadMore from '$lib/components/LoadMore.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import CampaignStatusBadge from '$lib/email/CampaignStatusBadge.svelte';
  import CategoryBadge from '$lib/email/CategoryBadge.svelte';
  import { CursorList } from '$lib/utils/cursor-list.svelte';
  import { formatDateTime, formatNumber, formatRelative } from '$lib/utils/format';
  import { Button, Link, Table, TableBody, TableCell, TableHeader, TableHeading, TableRow } from '@immich/ui';
  import { mdiEmailEditOutline } from '@mdi/js';
  import { onMount } from 'svelte';

  type Stage = 'dispatched' | 'scheduled' | 'draft';

  const tabs: Array<{ stage: Stage; label: string; empty: string }> = [
    { stage: 'dispatched', label: 'Sent', empty: 'No emails sent yet.' },
    { stage: 'scheduled', label: 'Scheduled', empty: 'Nothing is scheduled.' },
    { stage: 'draft', label: 'Drafts', empty: 'No saved drafts.' },
  ];

  const stage = $derived<Stage>(
    tabs.find((tab) => tab.stage === page.url.searchParams.get('stage'))?.stage ?? 'dispatched',
  );
  const tab = $derived(tabs.find((candidate) => candidate.stage === stage)!);

  const list = $derived(
    new CursorList<EmailCampaignDto>(
      (cursor) => listEmailCampaigns({ cursor, limit: '50', stage }),
      'Failed to load email campaigns',
    ),
  );

  $effect(() => {
    void list.reload();
  });

  const isLive = (campaign: EmailCampaignDto) =>
    campaign.status === 'sending' ||
    (campaign.status === 'scheduled' &&
      campaign.scheduledAt !== null &&
      Date.parse(campaign.scheduledAt) <= Date.now());

  const refreshLive = async () => {
    const live = list.items.filter((campaign) => isLive(campaign));
    const updates = await Promise.allSettled(live.map((campaign) => getEmailCampaign(campaign.id)));
    const byId = new Map(
      updates.flatMap((update) =>
        update.status === 'fulfilled' ? [[update.value.campaign.id, update.value.campaign]] : [],
      ),
    );
    if (byId.size > 0) {
      list.items = list.items.map((campaign) => byId.get(campaign.id) ?? campaign);
    }
  };

  onMount(() => {
    const timer = setInterval(() => void refreshLive(), 3000);
    return () => clearInterval(timer);
  });

  const subjectOf = (campaign: EmailCampaignDto) => campaign.subject.trim() || '(no subject)';
  const hrefOf = (campaign: EmailCampaignDto) =>
    campaign.status === 'draft' ? `/email/compose?draft=${campaign.id}` : `/email/campaigns/${campaign.id}`;
</script>

<PageHeader title="Email campaigns" description="Sent, scheduled and draft emails, with per-recipient delivery.">
  {#snippet actions()}
    <Button href="/email/compose" leadingIcon={mdiEmailEditOutline}>Compose</Button>
  {/snippet}
</PageHeader>

<div class="mb-4 flex gap-1" role="tablist" aria-label="Campaign stage">
  {#each tabs as candidate (candidate.stage)}
    <Button
      href="/email/campaigns?stage={candidate.stage}"
      role="tab"
      aria-selected={candidate.stage === stage}
      size="small"
      variant={candidate.stage === stage ? 'filled' : 'ghost'}
      color="secondary">{candidate.label}</Button
    >
  {/each}
</div>

{#if list.items.length === 0}
  <EmptyState
    loading={list.pending || list.loading}
    failed={list.failed}
    onRetry={() => list.reload()}
    message={tab.empty}
  />
{:else}
  <div class="overflow-x-auto">
    <Table striped spacing="small">
      <TableHeader>
        <TableHeading>Subject</TableHeading>
        <TableHeading>Category</TableHeading>
        {#if stage === 'dispatched'}
          <TableHeading>Status</TableHeading>
          <TableHeading>Recipients</TableHeading>
          <TableHeading>Sent</TableHeading>
          <TableHeading>Failed</TableHeading>
          <TableHeading>Started</TableHeading>
        {:else if stage === 'scheduled'}
          <TableHeading>Status</TableHeading>
          <TableHeading>Recipients</TableHeading>
          <TableHeading>Sends</TableHeading>
        {:else}
          <TableHeading>Last edited</TableHeading>
        {/if}
        <TableHeading>By</TableHeading>
      </TableHeader>
      <TableBody>
        {#each list.items as campaign (campaign.id)}
          <TableRow>
            <TableCell class="max-w-sm"><Link href={hrefOf(campaign)}>{subjectOf(campaign)}</Link></TableCell>
            <TableCell><CategoryBadge category={campaign.category} /></TableCell>
            {#if stage === 'dispatched'}
              <TableCell><CampaignStatusBadge status={campaign.status} /></TableCell>
              <TableCell>{formatNumber(campaign.recipientCount)}</TableCell>
              <TableCell>{formatNumber(campaign.sentCount)}</TableCell>
              <TableCell class={campaign.failedCount > 0 ? 'text-danger' : ''}
                >{formatNumber(campaign.failedCount)}</TableCell
              >
              <TableCell title={formatDateTime(campaign.startedAt)}>{formatRelative(campaign.startedAt)}</TableCell>
            {:else if stage === 'scheduled'}
              <TableCell><CampaignStatusBadge status={campaign.status} /></TableCell>
              <TableCell>{formatNumber(campaign.recipientCount)}</TableCell>
              <TableCell title={formatRelative(campaign.scheduledAt)}>{formatDateTime(campaign.scheduledAt)}</TableCell>
            {:else}
              <TableCell title={formatDateTime(campaign.updatedAt)}>{formatRelative(campaign.updatedAt)}</TableCell>
            {/if}
            <TableCell class="break-all">{campaign.createdBy}</TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  </div>
  <LoadMore hasMore={list.hasMore} loading={list.loading} onclick={() => list.more()} />
{/if}
