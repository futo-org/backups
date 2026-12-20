<script lang="ts">
  import BillingAlerts from "$lib/components/billing/BillingAlerts.svelte";
  import BillingEndsAlert from "$lib/components/billing/BillingEndsAlert.svelte";
  import BillingNewCard from "$lib/components/billing/BillingNewCard.svelte";
  import BillingSubscribe from "$lib/components/billing/BillingSubscribe.svelte";
  import Accordion from "$lib/components/ui/Accordion.svelte";
  import FormatStorageMonths from "$lib/components/util/FormatStorageMonths.svelte";
  import Suspense from "$lib/components/util/Suspense.svelte";
  import {
    futoBackupsConfirmSubscription,
    futoBackupsCreateSubscription,
    futoBackupsFinishPaymentMethod,
    futoBackupsReplacePaymentMethod,
    futoBackupsStartCheckout,
    futoBackupsStartPaymentMethod,
    type BillingPaymentMethodDto,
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
  import {
    formatBytes,
    formatCountry,
    formatDate,
    formatMoney,
  } from "$lib/utils/format";
  import { handleError } from "$lib/utils/handle-error";
  import { openUrl } from "$lib/utils/url";
  import {
    Alert,
    Button,
    Field,
    getLocale,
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

  let isPaymentFixed = $state(false);
  let isStartingNewCard = $state(false);
  let newCard = $state<BillingPaymentMethodDto["form"]>(null);

  let blockedPageUrl = $state<string>();

  const openInNewTab = (url: string) => {
    if (!openUrl(url, "_blank")) {
      blockedPageUrl = url;
    }
  };

  const onFixPayment = async () => {
    isStartingNewCard = true;
    try {
      const { url, form } = await futoBackupsStartPaymentMethod();
      newCard = form;
      if (url) {
        openInNewTab(url);
      }
    } catch (error) {
      handleError(error, $t`Something went wrong. Try again in a few minutes.`);
    } finally {
      isStartingNewCard = false;
    }
  };

  const onSubscribed = async () => {
    paid = true;
    await refreshBilling();
  };

  const onCardReplaced = async () => {
    newCard = null;
    isPaymentFixed = true;
    await refreshBilling();
  };
</script>

{#snippet tabButton(label: string, href: string | undefined)}
  <Button
    {href}
    target="_blank"
    rel="noreferrer"
    shape="round"
    trailingIcon={mdiOpenInNew}>{label}</Button
  >
{/snippet}

{#snippet continueTo(message: string, href: string | undefined)}
  <Stack gap={4}>
    <Text size="small" color="muted">{message}</Text>
    <div class="flex">
      {@render tabButton($t`Continue`, href)}
    </div>
  </Stack>
{/snippet}

{#snippet webFallback()}
  {@render continueTo(
    $t`You can finish paying on the FUTO Backups website.`,
    webLink("/dashboard/billing"),
  )}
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
          <BillingAlerts {billing} {checkout} {isPaymentFixed} />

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
                ? formatBytes(billableBytes.data, getLocale())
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

          {#if billing.enabled && isFailing && newCard}
            <Field
              label={$t`Billing country`}
              description={$t`The country of your billing address.`}
              color="primary"
              readOnly
            >
              <Input value={formatCountry(newCard.country)} />
            </Field>
            <BillingNewCard
              form={newCard}
              replacePaymentMethod={futoBackupsReplacePaymentMethod}
              finishPaymentMethod={futoBackupsFinishPaymentMethod}
              onReplaced={onCardReplaced}
              buttonShape="round"
              fallback={webFallback}
            />
          {/if}

          {#if billing.enabled && !billing.payer && checkout !== "pending" && !isOpen}
            <Suspense query={countriesQuery}>
              {#snippet children({ countries })}
                <BillingSubscribe
                  managedAuthorization={billing.managedAuthorization}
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

          {#if blockedPageUrl}
            {@render continueTo(
              $t`Your browser blocked the payment page.`,
              blockedPageUrl,
            )}
          {/if}

          {#if billing.enabled && (billing.payer || isOpen)}
            <HStack wrap class="justify-end">
              {#if billing.payer}
                {@render tabButton(
                  $t`Go to Family`,
                  webLink("/dashboard/family"),
                )}
              {:else if isFailing}
                {#if !newCard}
                  <Button
                    shape="round"
                    onclick={onFixPayment}
                    loading={isStartingNewCard}
                    >{$t`Fix payment details`}</Button
                  >
                {/if}
              {:else}
                {@render tabButton(
                  $t`Manage billing`,
                  webLink("/dashboard/billing"),
                )}
              {/if}
            </HStack>
          {/if}
        </Stack>
      {/snippet}
    </Suspense>
  </Accordion>
{/if}
