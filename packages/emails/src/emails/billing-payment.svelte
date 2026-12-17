<script lang="ts">
  import { Button, Heading, Section, Text } from '@better-svelte-email/components';
  import type { BillingPaymentDetails, BillingPaymentStage } from '../index';
  import ButtonFallback from '../lib/button-fallback.svelte';
  import Layout from '../lib/layout.svelte';
  import { keepTogether } from '../lib/text';
  import TextLink from '../lib/text-link.svelte';

  let {
    stage,
    pausesOn,
    payment,
    retentionDays,
    billingUrl,
  }: {
    stage: BillingPaymentStage;
    pausesOn: string;
    payment: BillingPaymentDetails | null;
    retentionDays: number;
    billingUrl: string;
  } = $props();

  const confirmUrl = $derived(payment?.needsAuthentication ? payment.paymentUrl : null);
  const primaryUrl = $derived(confirmUrl ?? billingUrl);
  const invoiceUrl = $derived(confirmUrl ? null : (payment?.paymentUrl ?? null));
</script>

<Layout preview={stage === 'failed' ? "We couldn't take your payment" : 'Your backups are paused'}>
  {#if stage === 'failed'}
    <Heading as="h2" class="mt-0 mb-4 text-lg font-semibold text-danger">
      Action needed: we couldn't take your payment
    </Heading>
    <Text class="mb-0 font-semibold">Deadline: {keepTogether(pausesOn)}</Text>
    <Text class="my-2"
      >After that, we pause backups and restores, and keep your data for {retentionDays} days without payment.</Text
    >
  {:else}
    <Heading as="h2" class="mt-0 mb-4 text-lg font-semibold text-danger">Action needed: your backups are paused</Heading
    >
    <Text>
      Your FUTO Backups payment is still failing, so we paused backups and restores. We keep your data for {retentionDays}
      days without payment.
    </Text>
  {/if}
  {#if payment}
    <Section class="my-4 rounded-xl bg-neutral-100 px-5 py-4">
      <Text class="m-0"><strong>Amount due:</strong> {payment.amountDue}</Text>
      {#if payment.card}
        <Text class="m-0"><strong>Card:</strong> {payment.card}</Text>
      {/if}
      {#if payment.reason}
        <Text class="m-0"><strong>Reason:</strong> {payment.reason}</Text>
      {/if}
    </Section>
  {/if}
  {#if confirmUrl}
    <Text>Your bank needs you to confirm this payment before it can go through.</Text>
  {:else}
    <Text>
      {stage === 'failed'
        ? 'Update your payment details to keep backing up.'
        : 'Update your payment details to resume.'}
    </Text>
  {/if}
  <Section class="my-8 text-center">
    <Button href={primaryUrl} class="rounded-lg bg-danger px-6 py-3 text-base font-medium text-white">
      {confirmUrl ? 'Confirm payment' : 'Update payment details'}
    </Button>
  </Section>
  {#if invoiceUrl}
    <Text>Or <TextLink href={invoiceUrl}>pay this invoice with another card</TextLink>.</Text>
  {/if}
  <ButtonFallback href={primaryUrl} />
</Layout>
