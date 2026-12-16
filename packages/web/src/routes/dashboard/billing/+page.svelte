<script lang="ts">
  import { goto } from "$app/navigation";
  import {
    cancelBillingSubscription,
    confirmBillingSubscription,
    finishBillingPaymentMethod,
    resumeBillingSubscription,
    openBillingPortal,
    createBillingSubscription,
    replaceBillingPaymentMethod,
    retryBillingPayment,
    startBillingCheckout,
    startBillingPaymentMethod,
  } from "@futo-org/backups-api-client";
  import {
    Alert,
    Badge,
    Button,
    Card,
    CardBody,
    CardDescription,
    CardHeader,
    CardTitle,
    Field,
    getLocale,
    Heading,
    HelperText,
    HStack,
    Icon,
    Link,
    modalManager,
    Select,
    Stack,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeading,
    TableRow,
    Text,
  } from "@immich/ui";
  import FormatStorageMonths from "$lib/components/FormatStorageMonths.svelte";
  import { useBilling } from "$lib/services/billing.service";
  import { FUTO_PAYMENTS_URL, PRIVACY_URL, TERMS_URL } from "$lib/constants";
  import {
    formatDate,
    formatMoney,
    formatShortDate,
    formatUnitPrice,
  } from "$lib/utils/format";
  import { handleError } from "$lib/utils/handle-error";
  import { mdiCreditCardOutline, mdiDownload, mdiOpenInNew } from "@mdi/js";
  import { onMount, untrack } from "svelte";
  import { plural, T, t } from "svelte-i18n-lingui";
  import PaymentForm from "./PaymentForm.svelte";

  type Action =
    "subscribe" | "manage" | "fixPayment" | "retry" | "keep" | "cancel";

  const { data } = $props();

  let paid = $state(false);
  const billingQuery = useBilling(
    untrack(() => data.billing),
    () => data.isReturningFromCheckout || paid,
  );
  const billing = $derived(billingQuery.data);
  const checkout = $derived.by(() => {
    if (!data.isReturningFromCheckout && !paid) {
      return null;
    }

    return billing.status === "active" ? "complete" : "pending";
  });

  const isOpen = $derived(
    billing.status === "active" ||
      (!billing.payer && billing.inactiveReason === "payment_failed"),
  );

  const isPaymentFailing = $derived(
    !billing.payer &&
      ((billing.status === "active" && billing.paymentFailedAt !== null) ||
        billing.inactiveReason === "payment_failed"),
  );

  const regionNames = new Intl.DisplayNames(getLocale(), {
    type: "region",
    fallback: "code",
  });

  const nameOf = (code: string) => regionNames.of(code) ?? code;
  const countries = $derived(
    data.countries
      .map(({ code }) => ({ value: code, label: nameOf(code) }))
      .toSorted((a, b) => a.label.localeCompare(b.label)),
  );

  const routeOf = (code?: string) =>
    data.countries.find((entry) => entry.code === code)?.route ?? null;

  let country = $state<string | undefined>(
    untrack(
      () => data.countries.find((entry) => entry.code === data.country)?.code,
    ) ??
      navigator.languages
        .map((tag) => new Intl.Locale(tag).region)
        .find((region) => region && routeOf(region) !== null),
  );

  let countryError = $state<string>();
  let countryControl = $state<HTMLElement>();
  let running = $state<Action>();
  let payment = $state<{
    publishableKey: string;
    customerSessionClientSecret: string;
  }>();
  let isPaymentFixed = $state(false);
  let newCard = $state<{
    publishableKey: string;
    customerSessionClientSecret: string;
    country: string;
  }>();
  const route = $derived(routeOf(country));
  const isUnavailable = $derived(country !== undefined && route === null);

  const run = async (action: Action, work: () => Promise<void>) => {
    running = action;
    try {
      await work();
    } catch (error) {
      handleError(error, $t`Something went wrong. Try again in a few minutes.`);
    } finally {
      running = undefined;
    }
  };

  const startPayment = (chosen: string) =>
    run("subscribe", async () => {
      const started = await startBillingCheckout({ country: chosen });

      if (country === chosen) {
        payment = started.payment ?? undefined;
      }
    });

  const onCountryChange = (value: string) => {
    country = value;
    countryError = undefined;
    payment = undefined;
    if (routeOf(value) === "self_managed") {
      void startPayment(value);
    }
  };

  const onSubscribe = (event: SubmitEvent) => {
    event.preventDefault();
    countryError = country
      ? undefined
      : $t`Select the country of your billing address`;
    if (!country) {
      countryControl?.querySelector("button")?.focus();
      return;
    }

    if (route === "self_managed") {
      void startPayment(country);
      return;
    }

    const chosen = country;
    void run("subscribe", async () => {
      const { url } = await startBillingCheckout({ country: chosen });

      if (url) {
        location.href = url;
      }
    });
  };

  const onPaid = async () => {
    payment = undefined;
    paid = true;
    await billingQuery.refetch();
  };

  const onManage = () =>
    run("manage", async () => {
      const { url } = await openBillingPortal();
      location.href = url;
    });

  const onFixPayment = () =>
    run("fixPayment", async () => {
      const { url, form } = await startBillingPaymentMethod();
      newCard = form ?? undefined;
      if (url) {
        location.href = url;
      }
    });

  const onNewCard = async (confirmationToken: string) => {
    const { clientSecret, setupIntent } = await replaceBillingPaymentMethod({
      confirmationToken,
    });

    return {
      clientSecret,
      finish: () => finishBillingPaymentMethod({ setupIntent }),
    };
  };

  const onCardReplaced = async () => {
    newCard = undefined;
    isPaymentFixed = true;
    await billingQuery.refetch();
  };

  const onFirstCard = async (confirmationToken: string) => {
    const { clientSecret, subscription } = await createBillingSubscription({
      country: country!,
      confirmationToken,
    });

    return {
      clientSecret,
      finish: () => confirmBillingSubscription({ subscription }),
    };
  };

  onMount(() => {
    if (data.isPaymentMethodUpdated) {
      void run("retry", async () => {
        try {
          await retryBillingPayment();
          isPaymentFixed = true;
        } finally {
          await goto("/dashboard/billing", { replaceState: true });
          await billingQuery.refetch();
        }
      });
    }
  });

  const onCancel = async () => {
    const confirmed = await modalManager.showDialog({
      title: $t`Cancel subscription?`,
      prompt: cancelPrompt,
      confirmText: $t`Cancel subscription`,
      confirmColor: "danger",
    });

    if (!confirmed) {
      return;
    }

    await run("cancel", async () => {
      await cancelBillingSubscription();
      await billingQuery.refetch();
    });
  };

  const onKeep = () =>
    run("keep", async () => {
      await resumeBillingSubscription();
      await billingQuery.refetch();
    });
</script>

{#snippet fixPayment()}
  {#if !newCard}
    <div class="mt-2">
      <Button onclick={onFixPayment} loading={running === "fixPayment"}
        >{$t`Fix payment details`}</Button
      >
    </div>
  {/if}
{/snippet}

{#snippet cancelPrompt()}
  <p>
    {$t`Your subscription stays active until the end of this billing period.`}
    <strong>{$t`To avoid extra charges, stop and delete your backups.`}</strong>
  </p>
{/snippet}

{#snippet pricing()}
  {#if !billing.payer && billing.pricePerTerabyteMonth && billing.currency}
    <Card>
      <CardHeader>
        <CardTitle>{$t`Pricing`}</CardTitle>
      </CardHeader>
      <CardBody>
        <Stack gap={4}>
          <Text fontWeight="bold" class="text-3xl"
            >{$t`${formatUnitPrice(billing.pricePerTerabyteMonth, billing.currency)} per TB-month`}</Text
          >
          <Stack gap={2}>
            <Heading tag="h2" size="tiny"
              >{$t`How your bill is calculated`}</Heading
            >
            <ol class="list-decimal space-y-2 ps-6">
              <li>
                <Text
                  >{$t`Each day, we count the most storage your backups used that day, after deduplication and compression. If you pay for a family, their backups count too.`}</Text
                >
              </li>
              <li>
                <Text
                  >{$t`Except for Immich, each object stored in a backup counts as at least 1 MB. Backups pack your files into larger objects, so this rarely adds anything.`}</Text
                >
              </li>
              <li>
                <Text
                  >{$t`Each day adds its share of a month: keeping 1 TB for a whole month (30.44 days on average) is 1 TB-month.`}</Text
                >
              </li>
              {#if billing.minimumMegabyteMonths > 0}
                <li>
                  <Text
                    ><T
                      msg="A period in which you store anything is charged for at least #."
                      ><FormatStorageMonths
                        megabyteMonths={billing.minimumMegabyteMonths}
                      /></T
                    ></Text
                  >
                </li>
              {/if}
              {#if billing.minimumMegabyteMonths > 0 && billing.minimumMegabyteMonthsCharge !== null}
                <li>
                  <Text
                    >{$t`That minimum costs ${formatMoney(billing.minimumMegabyteMonthsCharge, billing.currency)}. Usage above it costs the price per TB-month.`}</Text
                  >
                </li>
              {:else}
                <li>
                  <Text
                    >{$t`Your bill is your usage in TB-months multiplied by the price.`}</Text
                  >
                </li>
              {/if}
              {#if billing.minimumCharge}
                <li>
                  <Text
                    >{$t`If a bill comes to less than ${formatMoney(billing.minimumCharge, billing.currency)}, we don't charge it yet and carry the usage to the next period. We always charge the period your subscription ends in.`}</Text
                  >
                </li>
              {/if}
            </ol>
          </Stack>
        </Stack>
      </CardBody>
    </Card>
  {/if}
{/snippet}

<svelte:head><title>{$t`Billing`} &middot; FUTO Backups</title></svelte:head>

<Stack gap={6}>
  <Stack gap={2}>
    <Heading tag="h1" size="medium">{$t`Billing`}</Heading>
    {#if !billing.payer}
      <Text color="muted"
        >{$t`You pay each month for the storage you've used, after deduplication and compression. Restores are free.`}</Text
      >
    {/if}
    <Button
      href={FUTO_PAYMENTS_URL}
      target="_blank"
      rel="noreferrer"
      variant="outline"
      color="secondary"
      trailingIcon={mdiOpenInNew}
      class="w-fit">{$t`Manage all of your FUTO payments`}</Button
    >
  </Stack>

  {#if !billing.enabled}
    <Alert color="info" title={$t`FUTO Backups is free during the beta.`} />
  {:else}
    {#if billing.startsAt && new Date(billing.startsAt) > new Date()}
      <Alert
        color="info"
        title={$t`Billing starts on ${formatDate(billing.startsAt)} (UTC). Your storage is free until then.`}
      />
    {/if}
    {#if isPaymentFixed && !isPaymentFailing}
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
      <Card>
        <CardHeader>
          <CardTitle
            >{$t`${billing.payer.name} pays for your storage.`}</CardTitle
          >
        </CardHeader>
        <CardBody>
          <Stack gap={4}>
            <Text
              >{$t`Your backups are part of ${billing.payer.name}'s family plan.`}</Text
            >
            <div>
              <Button href="/dashboard/family" class="w-fit"
                >{$t`Go to Family`}</Button
              >
            </div>
          </Stack>
        </CardBody>
      </Card>
    {:else if billing.status === "active" && billing.paymentFailedAt}
      <Alert
        color="warning"
        title={$plural(billing.gracePeriodDays, {
          one: "Your last payment failed. We pause backups # day after a failed payment. Update your payment details to keep backing up.",
          other:
            "Your last payment failed. We pause backups # days after a failed payment. Update your payment details to keep backing up.",
        })}
      >
        {@render fixPayment()}
      </Alert>
    {:else if billing.inactiveReason === "payment_failed"}
      <Alert
        color="danger"
        title={$t`A payment failed, so we paused your backups and restores. Your data is kept for ${billing.retentionDays} days without payment. Update your payment details to resume.`}
      >
        {@render fixPayment()}
      </Alert>
    {/if}

    {#if newCard && isPaymentFailing}
      <Card>
        <CardHeader>
          <CardTitle>{$t`New card`}</CardTitle>
        </CardHeader>
        <CardBody>
          <PaymentForm
            {...newCard}
            countryName={nameOf(newCard.country)}
            submitLabel={$t`Pay and save card`}
            note={$t`We charge your overdue payment to this card now, and use it for future payments.`}
            onCard={onNewCard}
            onPaid={onCardReplaced}
          />
        </CardBody>
      </Card>
    {/if}

    {#if isOpen}
      <Card>
        <CardHeader>
          <CardTitle>{$t`This period`}</CardTitle>
          {#if billing.currentPeriodStart && billing.currentPeriodEnd}
            <CardDescription
              >{$t`${formatDate(billing.currentPeriodStart)} to ${formatDate(billing.currentPeriodEnd)} (UTC)`}</CardDescription
            >
          {/if}
        </CardHeader>
        <CardBody>
          <Stack gap={4}>
            {#if billing.estimate}
              <Stack gap={1}>
                <Text size="small" color="muted">{$t`Estimated so far`}</Text>
                <Text fontWeight="bold" class="text-3xl"
                  >{formatMoney(
                    billing.estimate.amount,
                    billing.estimate.currency,
                  )}</Text
                >
                <HStack wrap class="gap-x-4 gap-y-1">
                  <Text size="small" color="muted"
                    ><FormatStorageMonths
                      megabyteMonths={billing.estimate.megabyteMonths}
                    /></Text
                  >
                  {#if billing.estimate.megabyteMonths > 0}
                    <Link href="/dashboard/billing/usage" class="text-sm"
                      >{$t`Usage by day`}</Link
                    >
                  {/if}
                </HStack>
                {#if billing.estimate.carriedOverMegabyteMonths > 0}
                  <Text size="small" color="muted"
                    >{$t`Includes usage from earlier periods, not charged yet:`}
                    <FormatStorageMonths
                      megabyteMonths={billing.estimate
                        .carriedOverMegabyteMonths}
                    /></Text
                  >
                {/if}
              </Stack>
            {/if}

            {#if billing.cancelAt}
              <Alert
                color={billing.activeBackups > 0 ? "warning" : "info"}
                title={$t`Your subscription ends on ${formatDate(billing.cancelAt)} (UTC).`}
              >
                {#if billing.activeBackups > 0}
                  <Text
                    >{$plural(billing.activeBackups, {
                      one: "You are still being charged for # active backup, delete it to avoid extra charges.",
                      other:
                        "You are still being charged for # active backups, delete them to avoid extra charges.",
                    })}</Text
                  >
                {/if}
                {#if billing.required && !billing.payer}
                  <Text
                    >{$t`Backups and restores stop when your subscription ends.`}</Text
                  >
                {/if}
              </Alert>
            {/if}

            <HStack wrap>
              {#if billing.cancelAt}
                <Button onclick={onKeep} loading={running === "keep"}
                  >{$t`Keep subscription`}</Button
                >
              {/if}
              <Button
                leadingIcon={mdiCreditCardOutline}
                variant={billing.cancelAt || isPaymentFailing
                  ? "ghost"
                  : "filled"}
                onclick={onManage}
                loading={running === "manage"}>{$t`Manage subscription`}</Button
              >
              {#if !billing.cancelAt && billing.currentPeriodEnd}
                <Button
                  color="danger"
                  variant="ghost"
                  onclick={onCancel}
                  loading={running === "cancel"}
                  >{$t`Cancel subscription`}</Button
                >
              {/if}
            </HStack>
          </Stack>
        </CardBody>
      </Card>
      {@render pricing()}
    {:else if checkout !== "pending" && !billing.payer}
      {#if billing.required && billing.activeBackups > 0}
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
      {@render pricing()}
      <Card>
        <CardHeader>
          <CardTitle>{$t`Subscribe`}</CardTitle>
        </CardHeader>
        <CardBody>
          <Stack gap={4}>
            <form onsubmit={onSubscribe}>
              <Stack gap={4}>
                <Field
                  label={$t`Billing country`}
                  description={route === "provider_merchant"
                    ? $t`Sold through Link, by Stripe. You can pay in your currency.`
                    : $t`The country of your billing address.`}
                  invalid={countryError !== undefined}
                >
                  <div bind:this={countryControl}>
                    <Select
                      options={countries}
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
                    title={$t`FUTO Backups cannot take payments from ${nameOf(country!)} yet.`}
                  />
                {:else if !payment}
                  <div>
                    <Button type="submit" loading={running === "subscribe"}
                      >{$t`Continue to payment`}</Button
                    >
                  </div>
                {/if}
              </Stack>
            </form>
            {#if payment && country}
              {#if data.user}
                <Stack gap={1}>
                  <Text size="small" color="muted">{$t`Email`}</Text>
                  <Text>{data.user.email}</Text>
                </Stack>
              {/if}
              {#key payment.customerSessionClientSecret}
                <PaymentForm
                  {...payment}
                  {country}
                  countryName={nameOf(country)}
                  submitLabel={$t`Subscribe`}
                  note={$t`You pay nothing today. Each month you pay for the storage you used.`}
                  onCard={onFirstCard}
                  {onPaid}
                />
              {/key}
            {/if}
            <Text size="small" color="muted">
              {$t`You pay each month for the storage you used, until you cancel. Stripe processes card payments. FUTO does not receive your card details.`}
              <Link href={TERMS_URL} target="_blank" rel="noreferrer"
                >{$t`Terms`}</Link
              >
              &middot;
              <Link href={PRIVACY_URL} target="_blank" rel="noreferrer"
                >{$t`Privacy`}</Link
              >
            </Text>
          </Stack>
        </CardBody>
      </Card>
    {/if}
  {/if}

  {#if billing.statements.length > 0}
    <Stack gap={2}>
      <Heading tag="h2" size="small">{$t`Statements`}</Heading>
      <Table>
        <TableHeader>
          <TableHeading>{$t`Period (UTC)`}</TableHeading>
          <TableHeading>{$t`Usage`}</TableHeading>
          <TableHeading>{$t`Total`}</TableHeading>
          <TableHeading><span class="sr-only">{$t`Invoice`}</span></TableHeading
          >
        </TableHeader>
        <TableBody>
          {#each billing.statements as statement (statement.id)}
            <TableRow>
              <TableCell>
                <T msg="# to #">
                  <span class="whitespace-nowrap"
                    >{formatShortDate(statement.periodStart)}</span
                  >
                  {#snippet second()}
                    <span class="whitespace-nowrap"
                      >{formatShortDate(statement.periodEnd)}</span
                    >
                  {/snippet}
                </T>
                {#if statement.status === "draft"}
                  <div class="mt-1">
                    <Badge size="small">{$t`Preview`}</Badge>
                  </div>
                {/if}
              </TableCell>
              <TableCell>
                {#if statement.megabyteMonths > 0}
                  <Link
                    href="/dashboard/billing/usage?{new URLSearchParams({
                      period: statement.periodStart,
                    })}"
                    ><FormatStorageMonths
                      megabyteMonths={statement.megabyteMonths}
                    /></Link
                  >
                {:else}
                  <FormatStorageMonths
                    megabyteMonths={statement.megabyteMonths}
                  />
                {/if}
                {#if statement.carriedOverMegabyteMonths > 0}
                  <Text size="tiny" color="muted"
                    ><T msg="+ # carried over"
                      ><FormatStorageMonths
                        megabyteMonths={statement.carriedOverMegabyteMonths}
                      /></T
                    ></Text
                  >
                {/if}
              </TableCell>
              <TableCell
                >{formatMoney(statement.total, statement.currency)}
                {#if statement.status === "draft" && billing.route === "provider_merchant"}
                  <Text size="tiny" color="muted">{$t`before tax`}</Text>
                {/if}
                {#if statement.carriedForward}
                  <Text size="tiny" color="muted"
                    >{$t`Carried to next period`}</Text
                  >
                {/if}</TableCell
              >
              <TableCell>
                {#if statement.documentUrl}
                  <Link href={statement.documentUrl} aria-label={$t`Invoice`}>
                    <Icon
                      icon={mdiDownload}
                      size="1.5rem"
                      class="mx-auto sm:hidden"
                    />
                    <span class="hidden sm:inline">{$t`Invoice`}</span>
                  </Link>
                {/if}
              </TableCell>
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </Stack>
  {/if}
</Stack>
