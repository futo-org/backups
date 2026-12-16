<script lang="ts">
  import type { AnnouncementSeverity } from '$lib/api/fetch-client';
  import { AnnouncementBanner, CloseButton, Link, Text } from '@immich/ui';

  type Props = {
    title: string;
    body: string;
    severity: AnnouncementSeverity;
    dismissable: boolean;
    linkLabel: string | null;
    linkUrl: string | null;
  };

  const { title, body, severity, dismissable, linkLabel, linkUrl }: Props = $props();
</script>

<AnnouncementBanner color={severity} class="rounded-lg">
  {#snippet content()}
    <div class="flex items-start gap-3">
      <div class="flex min-w-0 grow flex-col gap-1">
        <Text fontWeight="bold">{title || 'Title'}</Text>
        <Text size="small" class="whitespace-pre-line">{body || 'Body'}</Text>
        {#if linkLabel && linkUrl}
          <Link href={linkUrl} target="_blank" rel="noopener noreferrer" class="text-sm">{linkLabel}</Link>
        {/if}
      </div>
      {#if dismissable}
        <CloseButton size="small" disabled />
      {/if}
    </div>
  {/snippet}
</AnnouncementBanner>
