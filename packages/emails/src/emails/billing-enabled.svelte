<script lang="ts">
  import { Button, Heading, Section, Text } from '@better-svelte-email/components';
  import type { BillingRetention, BillingUsage } from '../index';
  import BillingAtRisk from '../lib/billing-at-risk.svelte';
  import BillingUsageSummary from '../lib/billing-usage.svelte';
  import ButtonFallback from '../lib/button-fallback.svelte';
  import Layout from '../lib/layout.svelte';
  import { keepTogether, retentionSentence } from '../lib/text';
  import TextLink from '../lib/text-link.svelte';

  let {
    exceededGigabytes,
    startsAt,
    started,
    usage,
    retention,
    billingUrl,
    backupsUrl,
  }: {
    exceededGigabytes?: number;
    startsAt: string;
    started: boolean;
    usage: BillingUsage | null;
    retention: BillingRetention;
    billingUrl: string;
    backupsUrl: string;
  } = $props();

  const date = $derived(keepTogether(startsAt));
  const stopped = $derived(started && usage !== null);
</script>

<Layout preview={stopped ? 'Subscribe now to keep your data' : `Billing starts on ${startsAt}`}>
  {#if stopped && usage}
    <Heading as="h2" class="mt-0 mb-4 text-lg font-semibold text-danger"
      >Action needed: your backups have stopped</Heading
    >
    <Text>
      {#if exceededGigabytes}
        Your account is using more than its {exceededGigabytes} GB of free storage. Backups and restores have stopped. Subscribe
        to resume backups and restores without removing data. You can also get back within your allowance by deleting entire
        backups you no longer need.
        <TextLink href={backupsUrl}>Review your backups</TextLink>
      {:else}
        Billing for FUTO Backups started on {date} (UTC), and your account has no payment method. We stopped your backups
        and restores until you subscribe.
      {/if}
    </Text>
    <BillingAtRisk {usage} {retention} />
  {:else if started}
    <Heading as="h2" class="mt-0 mb-4 text-lg font-semibold">Billing is now on for your account</Heading>
    <Text>
      Billing for FUTO Backups started on {date} (UTC). Add a payment method on the billing page before you start backing
      up.
    </Text>
  {:else}
    <Heading as="h2" class="mt-0 mb-4 text-lg font-semibold">Billing starts on {date}</Heading>
    <Text class="mb-0 font-semibold">Deadline: {date}, 00:00 UTC</Text>
    <Text class="my-2">
      Without a subscription by then, backups and restores stop. {retentionSentence(retention)}
    </Text>
    <Text class="mt-0">Add a payment method on the billing page. Nothing is charged before {date}.</Text>
    {#if usage}
      <BillingUsageSummary {usage} />
    {/if}
  {/if}
  <Section class="my-8 text-center">
    <Button
      href={billingUrl}
      class="rounded-lg {stopped ? 'bg-danger' : 'bg-primary'} px-6 py-3 text-base font-medium text-white"
    >
      {stopped ? 'Subscribe now' : 'Set up billing'}
    </Button>
  </Section>
  {#if usage && !started}
    <Text>
      More than you expected, or test data? Delete the backups you don't want to keep before {date}.
      <TextLink href={backupsUrl}>Review your backups</TextLink>
    </Text>
  {/if}
  <ButtonFallback href={billingUrl} />
</Layout>
