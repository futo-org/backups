<script lang="ts">
  import type { BillingDto } from "$lib/fetch-client";
  import {
    isBillingOpen,
    isPaymentFailing,
    isStorageCovered,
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

  const isEntitled = $derived(isStorageCovered(billing));

  const allowance = $derived(billing.storageAllowance ?? billing.entitlement);
  const subscriberGrant = $derived(billing.subscriptionEntitlement);
  const subscriberTitle = $derived.by(() => {
    if (
      !subscriberGrant ||
      (!subscriberGrant.active && isPaymentFailing(billing))
    ) {
      return null;
    }

    const { freeGigabytes, active, keepMinimum } = subscriberGrant;
    if (keepMinimum) {
      if (billing.payer) {
        return freeGigabytes === undefined
          ? $t`Your family gets unlimited storage at the base price with an active subscription.`
          : $t`Your family gets an extra ${freeGigabytes} GB at the base price with an active subscription.`;
      }
      if (active) {
        return freeGigabytes === undefined
          ? $t`Your plan includes unlimited storage at the base price.`
          : $t`Your plan includes an extra ${freeGigabytes} GB at the base price.`;
      }
      return freeGigabytes === undefined
        ? $t`Subscribe to get unlimited storage at the base price.`
        : $t`Subscribe to get an extra ${freeGigabytes} GB at the base price.`;
    }

    if (billing.payer) {
      return freeGigabytes === undefined
        ? $t`Your family gets unlimited free storage with an active subscription.`
        : $t`Your family gets ${freeGigabytes} GB of free storage with an active subscription.`;
    }

    if (active) {
      return freeGigabytes === undefined
        ? $t`Your subscription includes unlimited free storage.`
        : $t`Your subscription includes ${freeGigabytes} GB of free storage.`;
    }

    return freeGigabytes === undefined
      ? $t`Subscribe to get unlimited free storage.`
      : $t`Subscribe to get ${freeGigabytes} GB of free storage.`;
  });

  const freeStorage = $derived.by(() => {
    if (!allowance) {
      return null;
    }

    const { endsAt, freeGigabytes } = allowance;

    if (freeGigabytes !== undefined) {
      if (billing.payer) {
        return endsAt === null
          ? $t`Your family shares ${freeGigabytes} GB of free storage.`
          : $t`Your family shares ${freeGigabytes} GB of free storage until ${formatDate(endsAt)} (UTC).`;
      }

      return endsAt === null
        ? $t`You have ${freeGigabytes} GB of free storage.`
        : $t`You have ${freeGigabytes} GB of free storage until ${formatDate(endsAt)} (UTC).`;
    }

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
  {#if billing.storageCredits}
    {@const credits = billing.storageCredits}
    {@const available = (credits.available / 1000).toLocaleString()}
    {@const funded = (credits.covered / 1000).toLocaleString()}
    {@const expiring = credits.history.find(
      (lot) => lot.available > 0 && lot.endsAt,
    )}
    <Alert
      color={credits.access || billing.payer || isBillingOpen(billing)
        ? "info"
        : "warning"}
      title={$t`${available} GB-months of storage credits available`}
    >
      {#if billing.payer}
        <Text
          >{$t`Your personal credits are on hold while your family owner pays for storage. Expiry dates still apply.`}</Text
        >
      {:else}
        <Text
          >{$t`Each month with billable storage uses at least 500 GB-months. Storing more uses credits faster.`}</Text
        >
        {#if credits.periodEnd && credits.covered > 0}
          <Text
            >{$t`Another ${funded} GB-months are already covered until ${formatDate(credits.periodEnd)} (UTC).`}</Text
          >
        {/if}
        {#if isBillingOpen(billing)}
          <Text
            >{$t`Credits cover your base price first. Your subscription pays for any remaining usage.`}</Text
          >
        {:else if credits.access}
          <Text
            >{$t`You can back up and restore without a card while your credits cover storage.`}</Text
          >
        {:else if !isEntitled}
          <Text>{$t`Add credits or subscribe to cover your storage.`}</Text>
        {/if}
      {/if}
      {#if expiring?.endsAt}
        <Text
          >{$t`${(expiring.available / 1000).toLocaleString()} GB-months expire on ${formatDate(expiring.endsAt)} (UTC).`}</Text
        >
      {/if}
      <details class="mt-2 text-sm">
        <summary class="cursor-pointer font-medium"
          >{$t`Credit history`}</summary
        >
        {#each credits.history as lot (lot.id)}
          <div
            class="mt-2 flex flex-wrap justify-between gap-x-3 border-t pt-2 tabular-nums"
          >
            <span
              >{formatDate(lot.createdAt)} · {$t`${(lot.amount / 1000).toLocaleString()} GB-months`}</span
            >
            <span
              >{$t`${(lot.spent / 1000).toLocaleString()} used`} · {lot.revokedAt
                ? $t`Withdrawn`
                : lot.endsAt
                  ? formatDate(lot.endsAt)
                  : $t`Never expires`}</span
            >
          </div>
        {/each}
      </details>
    </Alert>
  {/if}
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
  {#if subscriberGrant && subscriberTitle}
    <Alert
      color={subscriberGrant.overQuota
        ? "warning"
        : subscriberGrant.active
          ? "success"
          : "info"}
      title={subscriberTitle}
    >
      {#if subscriberGrant.keepMinimum}
        {#if subscriberGrant.minimumWaivedGigabytes !== undefined}
          <Text
            >{subscriberGrant.minimumWaivedUntil
              ? $t`The base price is waived up to ${subscriberGrant.minimumWaivedGigabytes} GB of storage until ${formatDate(subscriberGrant.minimumWaivedUntil)} (UTC).`
              : $t`The base price is waived up to ${subscriberGrant.minimumWaivedGigabytes} GB of storage.`}</Text
          >
        {:else}
          <Text
            >{$t`The monthly base price applies even if you use no storage.`}</Text
          >
        {/if}
        {#if subscriberGrant.overQuota}
          <Text
            >{$t`Usage above the plan and extra storage is billed at the standard rate.`}</Text
          >
        {/if}
      {:else if subscriberGrant.overQuota}
        <Text>{$t`Storage usage exceeds the free allowance.`}</Text>
      {/if}
      {#if subscriberGrant.endsAt}
        <Text
          >{$t`This allowance ends on ${formatDate(subscriberGrant.endsAt)} (UTC).`}</Text
        >
      {/if}
      {#if allowance?.freeGigabytes !== undefined}
        <Text
          >{allowance.endsAt
            ? $t`Without a subscription, the allowance is ${allowance.freeGigabytes} GB until ${formatDate(allowance.endsAt)} (UTC).`
            : $t`Without a subscription, the allowance is ${allowance.freeGigabytes} GB.`}</Text
        >
      {/if}
      {#if !subscriberGrant.keepMinimum && subscriberGrant.freeGigabytes !== undefined && !billing.payer}
        <Text
          >{$t`Standard minimum charges apply if you exceed the allowance.`}</Text
        >
      {/if}
    </Alert>
  {:else if freeStorage}
    <Alert
      color={allowance?.overQuota ? "warning" : "success"}
      title={freeStorage}
    >
      {#if allowance?.freeGigabytes !== undefined}
        {#if allowance.overQuota}
          <Text>{$t`Storage usage exceeds the free allowance.`}</Text>
        {/if}
        {#if !billing.payer && !isBillingOpen(billing) && !allowance.overQuota}
          <Text
            >{$t`You can back up and restore within this allowance without a subscription or card.`}</Text
          >
        {/if}
        {#if !billing.payer}
          <Text
            >{$t`A subscription covers storage above this amount. Standard minimum charges apply to excess usage.`}</Text
          >
        {/if}
      {/if}
    </Alert>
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
