<script lang="ts">
  import type { BillingDto } from "$lib/fetch-client";
  import {
    isBillingOpen,
    isPaymentFailing,
    type CheckoutState,
  } from "$lib/utils/billing";
  import { formatDate, formatMoney } from "$lib/utils/format";
  import { Alert, Text } from "@immich/ui";
  import type { Snippet } from "svelte";
  import { plural, t } from "svelte-i18n-lingui";

  type Props = {
    billing: BillingDto;
    checkout: CheckoutState;
    isPaymentFixed: boolean;
    paymentAction?: Snippet;
  };

  const { billing, checkout, isPaymentFixed, paymentAction }: Props = $props();

  const isEntitled = $derived(billing.entitlement !== null);

  const freeStorage = $derived.by(() => {
    if (!billing.entitlement) {
      return null;
    }

    const { endsAt } = billing.entitlement;

    if (billing.payer) {
      return endsAt === null
        ? $t`All of your family's storage is free.`
        : $t`All of your family's storage is free until ${formatDate(endsAt)} (UTC).`;
    }

    return endsAt === null
      ? $t`All of your storage is free.`
      : $t`All of your storage is free until ${formatDate(endsAt)} (UTC).`;
  });
</script>

{#if !billing.enabled}
  <Alert color="info" title={$t`Your storage isn't charged.`} />
{:else}
  {#if billing.startsAt && new Date(billing.startsAt) > new Date()}
    <Alert
      color="info"
      title={$t`Your storage is free until ${formatDate(billing.startsAt)} (UTC).`}
    >
      <Text
        >{$t`From then on, we count the storage you use and charge for it at the end of each monthly billing period.`}</Text
      >
      {#if billing.minimumCharge && billing.currency}
        <Text
          >{$t`If you owe less than ${formatMoney(billing.minimumCharge, billing.currency)}, we wait and add it to a later bill, unless your subscription is ending.`}</Text
        >
      {/if}
    </Alert>
  {/if}
  {#if freeStorage}
    <Alert color="success" title={freeStorage} />
  {/if}

  {#if isPaymentFixed && !isPaymentFailing(billing)}
    <Alert color="success" title={$t`Payment received`}>
      <Text>{$t`Your backups can continue.`}</Text>
    </Alert>
  {:else if checkout === "complete"}
    <Alert color="success" title={$t`You're subscribed`}>
      <Text>{$t`Thank you. You can back up now.`}</Text>
    </Alert>
  {:else if checkout === "pending"}
    <Alert
      color="info"
      title={$t`Stripe is confirming your payment. Checking again in a few seconds…`}
    />
  {/if}

  {#if billing.payer}
    {#if !billing.payer.backupsAllowed}
      <Alert
        color="danger"
        title={$t`We paused your backups and restores, and kept your data. Ask ${billing.payer.name} to fix billing for your family.`}
      />
    {/if}
  {:else if isPaymentFailing(billing) && isEntitled}
    <Alert
      color="warning"
      title={$t`A payment failed. Your storage is free for now, so your backups continue. Update your payment details to pay what you owe.`}
    >
      {@render paymentAction?.()}
    </Alert>
  {:else if billing.status === "active" && billing.paymentFailedAt}
    <Alert
      color="warning"
      title={$plural(billing.gracePeriodDays, {
        one: "Your last payment failed. We pause backups # day after a failed payment. Update your payment details to keep backing up.",
        other:
          "Your last payment failed. We pause backups # days after a failed payment. Update your payment details to keep backing up.",
      })}
    >
      {@render paymentAction?.()}
    </Alert>
  {:else if billing.inactiveReason === "payment_failed"}
    <Alert
      color="danger"
      title={$t`A payment failed, so we paused your backups and restores. Your data is kept for ${billing.retentionDays} days without payment. Update your payment details to resume.`}
    >
      {@render paymentAction?.()}
    </Alert>
  {:else if checkout !== "pending" && !isBillingOpen(billing) && billing.required && billing.activeBackups > 0 && !isEntitled}
    <Alert
      color="danger"
      title={$plural(billing.activeBackups, {
        one: "Your # backup is at risk",
        other: "Your # backups are at risk",
      })}
    >
      <Text
        >{billing.coveredUntil
          ? $t`Nobody is paying for your storage, your backups will continue until 00:00 UTC. After that, backups and restores will stop. We keep your data for ${billing.retentionDays} days without payment. Subscribe to keep your data.`
          : $t`Nobody is paying for your storage, so backups and restores have stopped. We keep your data for ${billing.retentionDays} days without payment. Subscribe to keep your data.`}</Text
      >
    </Alert>
  {/if}
{/if}
