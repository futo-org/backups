<script lang="ts">
  import { Alert, Button, Stack, Text, type Shape } from "@immich/ui";
  import { handleError } from "$lib/utils/handle-error";
  import {
    loadStripe,
    type Stripe,
    type StripeElements,
  } from "@stripe/stripe-js";
  import { onMount, type Snippet } from "svelte";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    publishableKey: string;
    customerSessionClientSecret: string;
    ipConfirmationUrl: string | null;
    country: string;
    countryName: string;
    submitLabel: string;
    note: string;
    onCard: (confirmationToken: string) => Promise<{
      clientSecret: string | null;
      finish: () => Promise<{ status: string }>;
    }>;
    onPaid: () => Promise<void>;
    buttonShape?: Shape;
    fallback: Snippet;
  };

  const {
    publishableKey,
    customerSessionClientSecret,
    ipConfirmationUrl,
    country,
    countryName,
    submitLabel,
    note,
    onCard,
    onPaid,
    buttonShape,
    fallback,
  }: Props = $props();

  let paymentNode = $state<HTMLElement>();
  let stripe = $state<Stripe>();
  let elements = $state<StripeElements>();
  let formCountry = $state<string>();
  let isUnavailable = $state(false);
  let busy = $state(false);
  let ipConfirmed = Promise.resolve();
  const isOtherCountry = $derived(
    formCountry !== undefined && formCountry !== country,
  );

  onMount(() => {
    if (ipConfirmationUrl) {
      ipConfirmed = fetch(ipConfirmationUrl, { method: "POST" })
        .then(({ ok }) => {
          isUnavailable ||= !ok;
        })
        .catch(() => {
          isUnavailable = true;
        });
    }

    let destroy = () => {};
    (async () => {
      const loaded = await loadStripe(publishableKey);

      if (!loaded) {
        throw new Error("Stripe.js did not load");
      }

      const style = getComputedStyle(document.documentElement);
      const canvas = document.createElement("canvas").getContext("2d")!;
      const token = (name: string) => {
        canvas.fillStyle = style.getPropertyValue(name).trim();
        canvas.fillRect(0, 0, 1, 1);
        const [red, green, blue] = canvas.getImageData(0, 0, 1, 1).data;

        return `rgb(${red}, ${green}, ${blue})`;
      };

      const primary = token("--immich-ui-primary-500");
      const danger = token("--immich-ui-danger-500");
      const border = token("--immich-ui-default-border");
      const muted = token("--immich-ui-dark-400");
      const created = loaded.elements({
        mode: "setup",
        currency: "usd",
        allowedPaymentMethodTypes: ["card"],
        paymentMethodCreation: "manual",
        setupFutureUsage: "off_session",
        customerSessionClientSecret,
        appearance: {
          theme: document.documentElement.classList.contains("dark")
            ? "night"
            : "stripe",
          labels: "above",
          variables: {
            colorPrimary: primary,
            colorBackground: token("--immich-ui-gray"),
            colorText: token("--immich-ui-dark"),
            colorTextSecondary: muted,
            colorTextPlaceholder: muted,
            colorDanger: danger,
            fontFamily: getComputedStyle(document.body).fontFamily,
            fontSizeBase: "16px",
            borderRadius: "12px",
            spacingUnit: "4px",
          },
          rules: {
            ".Input": { border: `1px solid ${border}`, boxShadow: "none" },
            ".Input:focus": {
              borderColor: primary,
              boxShadow: `0 0 0 1px ${primary}`,
            },
            ".Input--invalid": {
              borderColor: danger,
              boxShadow: `0 0 0 1px ${danger}`,
            },
          },
        },
      });

      const payment = created.create("payment", {
        layout: "tabs",
        wallets: { applePay: "never", googlePay: "never", link: "never" },
        defaultValues: { billingDetails: { address: { country } } },
      });

      payment.on("change", ({ value, empty }) => {
        const documented = value.billingDetails as
          { country?: string } | undefined;
        const reported = value.payment_method
          ? (value.payment_method.billing_details?.address?.country ?? "")
          : (value.billingDetails?.address?.country ??
            documented?.country ??
            formCountry);
        const isBeforeDefaults =
          formCountry === undefined && empty && reported !== country;

        if (isBeforeDefaults) {
          return;
        }

        formCountry = reported;
      });

      payment.mount(paymentNode!);
      destroy = () => payment.destroy();
      stripe = loaded;
      elements = created;
    })().catch(() => {
      isUnavailable = true;
    });

    return () => destroy();
  });

  const onSubmit = async (event: SubmitEvent) => {
    event.preventDefault();

    if (!stripe || !elements || isOtherCountry) {
      return;
    }

    busy = true;
    try {
      const submitted = await elements.submit();

      if (submitted.error) {
        throw submitted.error;
      }

      const made = await stripe.createConfirmationToken({
        elements,
        params: { return_url: location.href },
      });

      if (made.error) {
        throw made.error;
      }

      await ipConfirmed;

      if (isUnavailable) {
        return;
      }

      const { clientSecret, finish } = await onCard(made.confirmationToken.id);

      if (clientSecret) {
        const authenticated = await stripe.handleNextAction({ clientSecret });

        if (authenticated.error) {
          throw authenticated.error;
        }

        const finished = await finish();

        if (finished.status === "requires_action") {
          throw new Error("The bank check is not finished");
        }
      }

      await onPaid();
    } catch (error) {
      handleError(error, $t`The payment did not go through. Try again.`);

      busy = false;
    }
  };
</script>

{#if isUnavailable}
  {@render fallback()}
{:else}
  <form onsubmit={onSubmit}>
    <Stack gap={4}>
      <div bind:this={paymentNode}></div>
      {#if isOtherCountry}
        <Alert
          color="danger"
          title={$t`The billing country must be ${countryName}, the one you chose. Choose another country above to pay from there.`}
        />
      {/if}
      <Text size="small" color="muted">{note}</Text>
      <div>
        <Button
          type="submit"
          shape={buttonShape}
          loading={busy || !elements}
          disabled={isOtherCountry}>{submitLabel}</Button
        >
      </div>
    </Stack>
  </form>
{/if}
