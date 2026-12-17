<script lang="ts">
  import { Button, Heading, Section, Text } from '@better-svelte-email/components';
  import type { BillingCancellationStage } from '../index';
  import ButtonFallback from '../lib/button-fallback.svelte';
  import Layout from '../lib/layout.svelte';
  import { countBackups, keepTogether } from '../lib/text';

  let {
    stage,
    endsAt,
    accessEndsAt,
    stopped,
    backups,
    billableData,
    retentionDays,
    billingUrl,
  }: {
    stage: BillingCancellationStage;
    endsAt: string;
    accessEndsAt: string | null;
    stopped: boolean;
    backups: number;
    billableData: string;
    retentionDays: number;
    billingUrl: string;
  } = $props();

  const date = $derived(keepTogether(endsAt));
  const accessDate = $derived(accessEndsAt && keepTogether(accessEndsAt));
  const untilBillingStarts = $derived(!stopped && accessEndsAt !== null && accessEndsAt !== endsAt);
</script>

<Layout preview={stage === 'scheduled' ? 'You cancelled your subscription' : 'Your subscription has ended'}>
  {#if stage === 'scheduled'}
    <Heading as="h2" class="mt-0 mb-4 text-lg font-semibold">You cancelled your subscription</Heading>
    <Text>Your FUTO Backups subscription ends on {date} (UTC).</Text>
  {:else}
    <Heading as="h2" class="mt-0 mb-4 text-lg font-semibold">Your subscription has ended</Heading>
    <Text>
      Your FUTO Backups subscription ended on {date} (UTC){stopped ? ', so backups and restores have stopped' : ''}.
    </Text>
  {/if}
  <Section class="my-4 rounded-xl bg-neutral-100 px-5 py-4">
    <Text class="m-0">You have {countBackups(backups)} with <strong>{billableData}</strong> of billable data.</Text>
  </Section>
  {#if stopped}
    <Text>
      We keep your data for {retentionDays} days without payment. To get it back, subscribe again: backups and restores resume
      straight away.
    </Text>
  {:else if untilBillingStarts}
    <Text>
      Billing hasn't started yet, so backups and restores keep working until it starts on {accessDate} (UTC). After that,
      they stop unless you subscribe, and we keep your data for {retentionDays} days without payment.
    </Text>
  {:else if accessDate}
    <Text>Backups and restores keep working until then. Usage up to {date} is billed on your final invoice.</Text>
    <Text>
      After {date}, backups and restores stop, and we keep your data for {retentionDays} days without payment.
    </Text>
  {:else}
    <Text>Billing hasn't started yet, so backups and restores keep working.</Text>
  {/if}
  <Section class="my-8 text-center">
    <Button href={billingUrl} class="rounded-lg bg-primary px-6 py-3 text-base font-medium text-white">
      {stage === 'scheduled' ? 'Keep my subscription' : 'Subscribe again'}
    </Button>
  </Section>
  <ButtonFallback href={billingUrl} />
</Layout>
