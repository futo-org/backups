<script lang="ts">
  import { Section, Text } from '@better-svelte-email/components';
  import type { BillingUsage } from '../index';
  import { countBackups } from './text';

  let { usage, retentionDays }: { usage: BillingUsage; retentionDays: number } = $props();
</script>

<Section class="my-4 rounded-xl border-2 border-solid border-danger px-5 py-4">
  <Text class="m-0 font-semibold text-danger">
    Your {usage.backups === 1 ? 'backup' : countBackups(usage.backups)} ({usage.storedData}) {usage.backups === 1
      ? 'is'
      : 'are'} at risk.
  </Text>
  <Text class="m-0">We only keep your data for {retentionDays} days without payment.</Text>
  <Text class="m-0">Estimated cost: <strong>{usage.monthlyCost}</strong> a month.</Text>
</Section>
