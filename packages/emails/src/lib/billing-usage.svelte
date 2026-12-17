<script lang="ts">
  import { Section, Text } from '@better-svelte-email/components';
  import type { BillingUsage } from '../index';
  import { countBackups } from './text';

  let { usage }: { usage: BillingUsage } = $props();
</script>

<Section class="my-4 rounded-xl bg-neutral-100 px-5 py-4">
  <Text class="m-0">
    <strong>Current usage:</strong>
    {usage.storedData} in {countBackups(usage.backups)}
  </Text>
  <Text class="m-0">
    At your current usage, you would be billed <strong>{usage.monthlyCost}</strong> a month.
  </Text>
</Section>
