<script lang="ts">
  import { Heading, Link, Section, Text } from '@better-svelte-email/components';
  import type { BillingAuthorizationEmailProps } from '../index';
  import Layout from '../lib/layout.svelte';

  let { acceptedAt, termsVersion, disclosure, authorizationText, billingUrl }: BillingAuthorizationEmailProps =
    $props();
</script>

<Layout preview="Your payment authorization for FUTO Backups">
  <Heading as="h2" class="mt-0 mb-4 text-lg font-semibold">Your payment authorization</Heading>
  <Text>On {acceptedAt}, you agreed to the following terms for FUTO Backups (version {termsVersion}).</Text>
  <Section class="my-4 rounded-xl bg-neutral-100 px-5 py-4">
    <Text>{disclosure}</Text>
    <Text>{authorizationText}</Text>
  </Section>
  <Text>Stripe Managed Payments still collects your payments. We’ll email you before that changes.</Text>
  <Text
    >Visit <Link href={billingUrl}>Billing</Link> to withdraw permission for future direct charges or cancel your subscription.</Text
  >
</Layout>
