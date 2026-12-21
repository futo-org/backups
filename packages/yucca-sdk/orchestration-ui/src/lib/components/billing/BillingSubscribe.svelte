<script lang="ts">
  import PaymentForm from "$lib/components/billing/PaymentForm.svelte";
  import { PRIVACY_URL, TERMS_URL } from "$lib/constants";
  import type {
    BillingCheckoutDto,
    BillingCheckoutRequestDto,
    BillingCountriesDto,
    BillingDto,
    BillingPaymentDto,
    BillingPaymentFinishRequestDto,
    BillingPaymentRequestDto,
  } from "$lib/fetch-client";
  import { formatCountry } from "$lib/utils/format";
  import { handleError } from "$lib/utils/handle-error";
  import {
    Alert,
    Button,
    Checkbox,
    Field,
    HelperText,
    HStack,
    Link,
    Select,
    Stack,
    Text,
    type Shape,
  } from "@immich/ui";
  import { untrack, type Snippet } from "svelte";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    managedAuthorization?: BillingDto["managedAuthorization"];
    countries: BillingCountriesDto["countries"];
    initialCountry?: string | null;
    email?: string;
    startCheckout: (
      dto: BillingCheckoutRequestDto,
    ) => Promise<BillingCheckoutDto>;
    createSubscription: (
      dto: BillingPaymentRequestDto,
    ) => Promise<BillingPaymentDto>;
    confirmSubscription: (
      dto: BillingPaymentFinishRequestDto,
    ) => Promise<BillingPaymentDto>;
    onRedirect: (url: string) => void;
    onPaid: () => Promise<void>;
    buttonShape?: Shape;
    fallback: Snippet;
  };

  const {
    countries,
    managedAuthorization,
    initialCountry,
    email,
    startCheckout,
    createSubscription,
    confirmSubscription,
    onRedirect,
    onPaid,
    buttonShape,
    fallback,
  }: Props = $props();

  const options = $derived(
    countries
      .map(({ code }) => ({ value: code, label: formatCountry(code) }))
      .toSorted((a, b) => a.label.localeCompare(b.label)),
  );

  const routeOf = (code?: string) =>
    countries.find((entry) => entry.code === code)?.route ?? null;

  let country = $state<string | undefined>(
    untrack(
      () => countries.find((entry) => entry.code === initialCountry)?.code,
    ) ??
      navigator.languages
        .map((tag) => new Intl.Locale(tag).region)
        .find((region) => region && routeOf(region) !== null),
  );

  let countryError = $state<string>();
  let countryControl = $state<HTMLElement>();
  let isStarting = $state(false);
  let payment = $state<BillingCheckoutDto["payment"]>(null);
  const route = $derived(routeOf(country));
  const isUnavailable = $derived(country !== undefined && route === null);

  const consentId = $props.id();
  let acceptedVersion = $state<string>();
  const offer = $derived(
    route === "provider_merchant" ? managedAuthorization : undefined,
  );
  const needsConsent = $derived(
    offer !== undefined &&
      (!offer || acceptedVersion !== offer.authorizationVersion),
  );

  const start = async (chosen: string) => {
    if (needsConsent || (offer && isStarting)) return;
    isStarting = true;
    try {
      const started = await startCheckout({
        country: chosen,
        ...(offer
          ? {
              authorization: {
                accepted: true,
                version: offer.authorizationVersion,
              },
            }
          : {}),
      });

      if (started.url && country === chosen) {
        onRedirect(started.url);
        return;
      }

      if (country === chosen) {
        payment = started.payment;
      }
    } catch (error) {
      handleError(error, $t`Something went wrong. Try again in a few minutes.`);
    } finally {
      isStarting = false;
    }
  };

  const onCountryChange = (value: string) => {
    acceptedVersion = undefined;
    country = value;
    countryError = undefined;
    payment = null;
    if (routeOf(value) === "self_managed") {
      void start(value);
    }
  };

  const onSubmit = (event: SubmitEvent) => {
    event.preventDefault();
    countryError = country
      ? undefined
      : $t`Select the country of your billing address`;
    if (!country) {
      countryControl?.querySelector("button")?.focus();
      return;
    }

    void start(country);
  };

  const onCard = async (confirmationToken: string) => {
    const { clientSecret, subscription } = await createSubscription({
      country: country!,
      confirmationToken,
    });

    return {
      clientSecret,
      finish: () => confirmSubscription({ subscription }),
    };
  };

  const onSubscribed = async () => {
    payment = null;
    await onPaid();
  };
</script>

<Stack gap={4} class="h-full">
  <form onsubmit={onSubmit}>
    <Stack gap={4}>
      <Field
        label={$t`Billing country`}
        color="primary"
        description={route === "provider_merchant"
          ? $t`Sold through Link, by Stripe. You can pay in your currency.`
          : $t`The country of your billing address.`}
        invalid={countryError !== undefined}
      >
        <div bind:this={countryControl}>
          <Select
            {options}
            value={country}
            onChange={onCountryChange}
            placeholder={$t`Select a country`}
          />
        </div>
        {#if countryError}
          <HelperText color="danger">{countryError}</HelperText>
        {/if}
      </Field>
      {#if isUnavailable}
        <Alert
          color="info"
          title={$t`FUTO Backups cannot take payments from ${formatCountry(country!)} yet.`}
        />
      {:else if !payment}
        {#if offer === null}
          <Alert
            color="info"
            title={$t`Pricing is unavailable. Refresh Billing to try again.`}
          />
        {:else if offer}
          <Stack gap={3} class="border-muted rounded-lg border p-4">
            <Text fontWeight="semi-bold">{$t`Payment authorization`}</Text>
            <Text size="small" color="muted">{offer.disclosure}</Text>
            <HStack gap={3} class="items-start">
              <Checkbox
                id={consentId}
                disabled={isStarting}
                bind:checked={
                  () => acceptedVersion === offer?.authorizationVersion,
                  (checked) =>
                    (acceptedVersion = checked
                      ? offer?.authorizationVersion
                      : undefined)
                }
              />
              <Text size="small"
                ><label for={consentId}>{offer.authorizationText}</label></Text
              >
            </HStack>
            <Text size="small">
              <Link href={TERMS_URL} target="_blank" rel="noreferrer"
                >{$t`Terms`}</Link
              >
              &middot;
              <Link href={PRIVACY_URL} target="_blank" rel="noreferrer"
                >{$t`Privacy`}</Link
              >
            </Text>
          </Stack>
        {/if}
        <div>
          <Button
            type="submit"
            shape={buttonShape}
            loading={isStarting}
            disabled={needsConsent}>{$t`Continue to payment`}</Button
          >
        </div>
      {/if}
    </Stack>
  </form>
  {#if payment && country}
    {#if email}
      <Stack gap={1}>
        <Text size="small" color="muted">{$t`Email`}</Text>
        <Text>{email}</Text>
      </Stack>
    {/if}
    {#key payment.customerSessionClientSecret}
      <PaymentForm
        {...payment}
        {country}
        countryName={formatCountry(country)}
        submitLabel={$t`Subscribe`}
        note={$t`You pay nothing today. Each month you pay for the storage you used.`}
        {onCard}
        onPaid={onSubscribed}
        {buttonShape}
        {fallback}
      />
    {/key}
  {/if}
  {#if !offer}
    <Text size="small" color="muted" class="mt-auto">
      {$t`You pay each month for the storage you used, until you cancel. Stripe processes card payments. FUTO does not receive your card details.`}
      <Link href={TERMS_URL} target="_blank" rel="noreferrer">{$t`Terms`}</Link>
      &middot;
      <Link href={PRIVACY_URL} target="_blank" rel="noreferrer"
        >{$t`Privacy`}</Link
      >
    </Text>
  {/if}
</Stack>
