<script lang="ts">
  import { Button, Heading, Section, Text } from '@better-svelte-email/components';
  import type { BillingRetention, BillingUsage } from '../index';
  import BillingAtRisk from '../lib/billing-at-risk.svelte';
  import ButtonFallback from '../lib/button-fallback.svelte';
  import Layout from '../lib/layout.svelte';
  import { billingReminderHeadline, keepTogether, retentionSentence } from '../lib/text';
  import TextLink from '../lib/text-link.svelte';

  let {
    daysLeft,
    startsAt,
    usage,
    retention,
    billingUrl,
    backupsUrl,
  }: {
    daysLeft: number;
    startsAt: string;
    usage: BillingUsage;
    retention: BillingRetention;
    billingUrl: string;
    backupsUrl: string;
  } = $props();

  const date = $derived(keepTogether(startsAt));
</script>

<Layout preview="Add a payment method before {startsAt}, 00:00 UTC">
  <Heading as="h2" class="mt-0 mb-4 text-lg font-semibold text-danger">
    {billingReminderHeadline(daysLeft, date)}
  </Heading>
  <Text class="mb-0 font-semibold">Deadline: {date}, 00:00 UTC</Text>
  <Text class="my-2">Without a subscription by then, we stop your backups and restores.</Text>
  <Text class="mt-0">Add a payment method on the billing page to keep backing up.</Text>
  <BillingAtRisk {usage} {retention} />
  <Section class="my-8 text-center">
    <Button href={billingUrl} class="rounded-lg bg-danger px-6 py-3 text-base font-medium text-white">
      Add a payment method
    </Button>
  </Section>
  <Text>
    Don't want to keep all of it? Delete what you don't need before {date}.
    <TextLink href={backupsUrl}>Review your backups</TextLink>
  </Text>
  <ButtonFallback href={billingUrl} />
</Layout>
