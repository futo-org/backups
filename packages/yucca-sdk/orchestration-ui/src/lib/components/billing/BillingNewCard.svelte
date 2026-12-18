<script lang="ts">
  import PaymentForm from "$lib/components/billing/PaymentForm.svelte";
  import type {
    BillingPaymentMethodDto,
    BillingPaymentMethodFinishRequestDto,
    BillingPaymentMethodReplaceRequestDto,
    BillingPaymentMethodResultDto,
  } from "$lib/fetch-client";
  import { formatCountry } from "$lib/utils/format";
  import type { Shape } from "@immich/ui";
  import type { Snippet } from "svelte";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    form: NonNullable<BillingPaymentMethodDto["form"]>;
    replacePaymentMethod: (
      dto: BillingPaymentMethodReplaceRequestDto,
    ) => Promise<BillingPaymentMethodResultDto>;
    finishPaymentMethod: (
      dto: BillingPaymentMethodFinishRequestDto,
    ) => Promise<BillingPaymentMethodResultDto>;
    onReplaced: () => Promise<void>;
    buttonShape?: Shape;
    fallback: Snippet;
  };

  const {
    form,
    replacePaymentMethod,
    finishPaymentMethod,
    onReplaced,
    buttonShape,
    fallback,
  }: Props = $props();

  const onCard = async (confirmationToken: string) => {
    const { clientSecret, setupIntent } = await replacePaymentMethod({
      confirmationToken,
    });

    return {
      clientSecret,
      finish: () => finishPaymentMethod({ setupIntent }),
    };
  };
</script>

<PaymentForm
  {...form}
  countryName={formatCountry(form.country)}
  submitLabel={$t`Pay and save card`}
  note={$t`We charge your overdue payment to this card now, and use it for future payments.`}
  {onCard}
  onPaid={onReplaced}
  {buttonShape}
  {fallback}
/>
