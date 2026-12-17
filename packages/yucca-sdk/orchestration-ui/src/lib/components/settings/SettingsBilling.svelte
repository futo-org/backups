<script lang="ts">
  import BillingAlerts from "$lib/components/billing/BillingAlerts.svelte";
  import BillingEndsAlert from "$lib/components/billing/BillingEndsAlert.svelte";
  import BillingSubscribe from "$lib/components/billing/BillingSubscribe.svelte";
  import Accordion from "$lib/components/ui/Accordion.svelte";
  import FormatStorageMonths from "$lib/components/util/FormatStorageMonths.svelte";
  import Suspense from "$lib/components/util/Suspense.svelte";
  import {
    futoBackupsConfirmSubscription,
    futoBackupsCreateSubscription,
    futoBackupsStartCheckout,
  } from "$lib/fetch-client";
  import { useBackends, useBillableBytes } from "$lib/services/backend.service";
  import {
    isBillingUnavailable,
    refreshBilling,
    useBilling,
    useBillingCountries,
  } from "$lib/services/billing.service";
  import {
    checkoutState,
    isBillingOpen,
    isPaymentFailing,
  } from "$lib/utils/billing";
  import { formatDate, formatMoney } from "$lib/utils/format";
  import {
    Alert,
    Button,
    Field,
    getByteUnitString,
    HStack,
    Input,
    Stack,
    Text,
  } from "@immich/ui";
  import { mdiCreditCardOutline, mdiOpenInNew } from "@mdi/js";
  import { t } from "svelte-i18n-lingui";

  let paid = $state(false);
  const billingQuery = useBilling(() => paid);
  const countriesQuery = useBillingCountries();
  const backendsQuery = useBackends();
  const billableBytes = useBillableBytes();

  const webUrl = $derived(
    backendsQuery.data?.find(({ type }) => type === "yucca")?.webUrl,
  );
  const webLink = (path: string) =>
    webUrl ? new URL(path, webUrl).href : undefined;

  const openInNewTab = (url: string) => {
    window.open(url, "_blank", "noreferrer");
  };

  const onSubscribed = async () => {
    paid = true;
    await refreshBilling();
  };
</script>

{#snippet webButton(label: string, path: string)}
  <Button
    href={webLink(path)}
    target="_blank"
    rel="noreferrer"
    shape="round"
    trailingIcon={mdiOpenInNew}>{label}</Button
  >
{/snippet}

{#snippet webFallback()}
  <Stack gap={4}>
    <Text size="small" color="muted"
      >{$t`You can finish paying on the FUTO Backups website.`}</Text
    >
    <div class="flex">
      {@render webButton($t`Continue`, "/dashboard/billing")}
    </div>
  </Stack>
{/snippet}

{#if !isBillingUnavailable(billingQuery.error)}
  <Accordion
    title={$t`Billing`}
    subtitle={$t`Manage your FUTO Backups subscription and billing.`}
    icon={mdiCreditCardOutline}
  >
    <Suspense query={billingQuery}>
      {#snippet children(billing)}
        {@const checkout = checkoutState(paid, billing)}
        {@const isOpen = isBillingOpen(billing)}
        {@const isFailing = isPaymentFailing(billing)}
        <Stack gap={4} class="pt-2">
          <BillingAlerts {billing} {checkout} isPaymentFixed={false} />

          {#if billing.enabled && billing.payer?.backupsAllowed}
            <Alert
              color="info"
              title={$t`${billing.payer.name} pays for your storage.`}
            >
              <Text
                >{$t`Your backups are part of ${billing.payer.name}'s family plan.`}</Text
              >
            </Alert>
          {/if}

          <BillingEndsAlert {billing} />

          <Field
            label={$t`Storage Used`}
            description={$t`How much storage your backups are using.`}
            color="primary"
            readOnly
          >
            <Input
              value={billableBytes.isSuccess
                ? getByteUnitString(billableBytes.data)
                : "—"}
            />
          </Field>

          {#if billing.enabled && isOpen && billing.estimate}
            <Field label={$t`Estimated so far`} color="primary" readOnly>
              <Input
                value={formatMoney(
                  billing.estimate.amount,
                  billing.estimate.currency,
                )}
              />
            </Field>
            <Text size="small" color="muted"
              ><FormatStorageMonths
                megabyteMonths={billing.estimate.megabyteMonths}
              />
              {#if billing.estimate.carriedOverMegabyteMonths > 0}
                {$t`Includes usage from earlier periods, not charged yet:`}
                <FormatStorageMonths
                  megabyteMonths={billing.estimate.carriedOverMegabyteMonths}
                />
              {/if}</Text
            >
          {/if}

          {#if billing.enabled && billing.status === "active" && !billing.cancelAt && billing.currentPeriodEnd}
            <Field
              label={$t`Next Billing Date`}
              description={$t`When your next FUTO Backups charge will occur.`}
              color="primary"
              readOnly
            >
              <Input value={`${formatDate(billing.currentPeriodEnd)} (UTC)`} />
            </Field>
          {/if}

          {#if billing.enabled && !billing.payer && checkout !== "pending" && !isOpen}
            <Suspense query={countriesQuery}>
              {#snippet children({ countries })}
                <BillingSubscribe
                  {countries}
                  startCheckout={futoBackupsStartCheckout}
                  createSubscription={futoBackupsCreateSubscription}
                  confirmSubscription={futoBackupsConfirmSubscription}
                  onRedirect={openInNewTab}
                  onPaid={onSubscribed}
                  buttonShape="round"
                  fallback={webFallback}
                />
              {/snippet}
            </Suspense>
          {/if}

          {#if billing.enabled && (billing.payer || isOpen)}
            <HStack wrap class="justify-end">
              {#if billing.payer}
                {@render webButton($t`Go to Family`, "/dashboard/family")}
              {:else if isFailing}
                {@render webButton(
                  $t`Fix payment details`,
                  "/dashboard/billing",
                )}
              {:else}
                {@render webButton($t`Manage billing`, "/dashboard/billing")}
              {/if}
            </HStack>
          {/if}
        </Stack>
      {/snippet}
    </Suspense>
  </Accordion>
{/if}
