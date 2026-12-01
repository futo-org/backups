<script lang="ts">
  import type { EmailCampaignDto } from '$lib/api/fetch-client';
  import { Badge } from '@immich/ui';

  type Props = { status: EmailCampaignDto['status'] };

  const { status }: Props = $props();

  const styles = {
    draft: { color: 'secondary', label: 'Draft' },
    scheduled: { color: 'primary', label: 'Scheduled' },
    sending: { color: 'info', label: 'Sending' },
    interrupted: { color: 'warning', label: 'Interrupted' },
    sent: { color: 'success', label: 'Sent' },
    partial: { color: 'danger', label: 'Partially failed' },
  } as const;
</script>

<Badge size="small" color={styles[status].color}>{styles[status].label}</Badge>
