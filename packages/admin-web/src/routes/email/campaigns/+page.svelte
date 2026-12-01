<script lang="ts">
  import { getEmailCampaign, listEmailCampaigns, type EmailCampaignDto } from '$lib/api/fetch-client';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import LoadMore from '$lib/components/LoadMore.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import CampaignStatusBadge from '$lib/email/CampaignStatusBadge.svelte';
  import { CursorList } from '$lib/utils/cursor-list.svelte';
  import { formatDateTime, formatNumber, formatRelative } from '$lib/utils/format';
  import { Button, Link, Table, TableBody, TableCell, TableHeader, TableHeading, TableRow } from '@immich/ui';
  import { mdiEmailEditOutline } from '@mdi/js';
  import { onMount } from 'svelte';

  const list = new CursorList<EmailCampaignDto>(
    (cursor) => listEmailCampaigns({ cursor, limit: '50' }),
    'Failed to load email campaigns',
  );

  const refreshSending = async () => {
    const sending = list.items.filter((campaign) => campaign.status === 'sending');
    const updates = await Promise.allSettled(sending.map((campaign) => getEmailCampaign(campaign.id)));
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
    void list.reload();
    const timer = setInterval(() => void refreshSending(), 3000);
    return () => clearInterval(timer);
  });
</script>

<PageHeader title="Email campaigns" description="Every email sent from the composer, with per-recipient delivery.">
  {#snippet actions()}
    <Button href="/email/compose" leadingIcon={mdiEmailEditOutline}>Compose</Button>
  {/snippet}
</PageHeader>

{#if list.items.length === 0}
  <EmptyState loading={list.pending} failed={list.failed} onRetry={() => list.reload()} message="No emails sent yet." />
{:else}
  <div class="overflow-x-auto">
    <Table striped spacing="small">
      <TableHeader>
        <TableHeading>Subject</TableHeading>
        <TableHeading>Status</TableHeading>
        <TableHeading>Recipients</TableHeading>
        <TableHeading>Sent</TableHeading>
        <TableHeading>Failed</TableHeading>
        <TableHeading>By</TableHeading>
        <TableHeading>Created</TableHeading>
      </TableHeader>
      <TableBody>
        {#each list.items as campaign (campaign.id)}
          <TableRow>
            <TableCell class="max-w-sm"><Link href="/email/campaigns/{campaign.id}">{campaign.subject}</Link></TableCell
            >
            <TableCell><CampaignStatusBadge status={campaign.status} /></TableCell>
            <TableCell>{formatNumber(campaign.recipientCount)}</TableCell>
            <TableCell>{formatNumber(campaign.sentCount)}</TableCell>
            <TableCell class={campaign.failedCount > 0 ? 'text-danger' : ''}
              >{formatNumber(campaign.failedCount)}</TableCell
            >
            <TableCell class="break-all">{campaign.createdBy}</TableCell>
            <TableCell title={formatDateTime(campaign.createdAt)}>{formatRelative(campaign.createdAt)}</TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  </div>
  <LoadMore hasMore={list.hasMore} loading={list.loading} onclick={() => list.more()} />
{/if}
