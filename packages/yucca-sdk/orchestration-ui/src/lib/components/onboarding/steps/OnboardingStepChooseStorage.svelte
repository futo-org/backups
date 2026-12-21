<script lang="ts">
  import { BYTES_PER_MEGABYTE, MEGABYTES_PER_TERABYTE } from "$lib/constants";
  import { usePricing } from "$lib/services/billing.service";
  import {
    formatBytes,
    formatDate,
    formatMoney,
    formatUnitPrice,
  } from "$lib/utils/format";
  import {
    Button,
    Heading,
    HStack,
    Icon,
    Link,
    Stack,
    Text,
  } from "@immich/ui";
  import { mdiCheckCircle, mdiCloseCircle } from "@mdi/js";
  import { t } from "svelte-i18n-lingui";
  import OnboardingStepLayout from "./OnboardingStepLayout.svelte";

  type Props = {
    onConfirm: () => void;
  };

  type Price = {
    amount: string;
    details: string[];
    highlight?: string;
  };

  const { onConfirm }: Props = $props();

  const pricing = usePricing();

  const features = $derived([$t`Subscription`, $t`FUTO Account`, $t`Hosted`]);

  const freeUntil = $derived.by(() => {
    const startsAt = pricing.data?.startsAt;
    return startsAt && new Date(startsAt) > new Date()
      ? formatDate(startsAt)
      : undefined;
  });

  const cloudPrice = $derived.by((): Price | undefined => {
    const data = pricing.data;
    if (!data?.pricePerTerabyteMonth || !data.currency) {
      return;
    }

    const perTerabyte = formatUnitPrice(
      data.pricePerTerabyteMonth,
      data.currency,
    );
    const highlight = freeUntil ? $t`Free until ${freeUntil}` : undefined;

    const amount = $t`${perTerabyte} per TB a month`;

    if (data.minimumMegabyteMonths === 0) {
      return { amount, details: [], highlight };
    }

    const included = formatBytes(data.minimumMegabyteMonths * BYTES_PER_MEGABYTE);
    const minimum = formatMoney(
      data.minimumMegabyteMonthsCharge ??
        Math.round(
          (data.minimumMegabyteMonths * Number(data.pricePerTerabyteMonth)) /
            MEGABYTES_PER_TERABYTE,
        ),
      data.currency,
    );

    return {
      amount,
      details: [$t`Minimum ${minimum}/month with ${included} included`],
      highlight,
    };
  });

  const options = $derived([
    {
      title: $t`FUTO Cloud`,
      description: $t`Hosted cloud backup storage from FUTO.`,
      available: true,
      price: cloudPrice,
    },
    {
      title: $t`S3 Bucket`,
      description: $t`Store backups on storage you manage.`,
      available: false,
      price: {
        amount: $t`Always free`,
        details: [$t`You only pay your storage provider.`],
        highlight: undefined,
      },
    },
    {
      title: $t`Buddy Backups`,
      description: $t`Store backups on storage shared by someone you trust.`,
      available: false,
      price: {
        amount: $t`Always free`,
        details: [],
        highlight: undefined,
      },
    },
  ]);

  const pricingUrl = $derived(
    pricing.data ? new URL("/pricing", pricing.data.webUrl) : undefined,
  );
</script>

<OnboardingStepLayout
  description={$t`Select where a copy of your Immich library should be stored.`}
  actions={[]}
  badge={false}
>
  <Stack gap={4}>
    <div class="grid gap-6 md:grid-cols-3">
      {#each options as option (option.title)}
        <div
          class="row-span-4 grid grid-rows-subgrid gap-6 rounded-2xl border p-6 {option.available
            ? 'border-primary border-2'
            : 'border-primary/30'}"
        >
          <Stack gap={1}>
            <Heading tag="h3" size="tiny" fontWeight="semi-bold"
              >{option.title}</Heading
            >
            <Text>{option.description}</Text>
          </Stack>

          <Stack gap={1}>
            {#if option.price}
              <Text size="large" fontWeight="bold">{option.price.amount}</Text>
              {#each option.price.details as detail (detail)}
                <Text size="small" color="muted">{detail}</Text>
              {/each}
              {#if option.price.highlight}
                <Text size="small" color="primary" fontWeight="semi-bold"
                  >{option.price.highlight}</Text
                >
              {/if}
            {/if}
          </Stack>

          <Stack gap={2}>
            {#each features as feature (feature)}
              <HStack gap={3} class="items-center">
                <Icon
                  icon={option.available ? mdiCheckCircle : mdiCloseCircle}
                  title={option.available ? $t`Included` : $t`Not included`}
                  size="1.5em"
                  class="shrink-0 {option.available
                    ? 'text-primary'
                    : 'text-primary/40'}"
                />
                <Text>{feature}</Text>
              </HStack>
            {/each}
          </Stack>

          {#if option.available}
            <Button shape="round" fullWidth onclick={onConfirm}
              >{$t`Confirm`}</Button
            >
          {:else}
            <Button shape="round" variant="outline" fullWidth disabled
              >{$t`Coming soon`}</Button
            >
          {/if}
        </div>
      {/each}
    </div>

    {#if pricingUrl}
      <Text size="small" class="text-center">
        <Link href={pricingUrl.href} target="_blank" rel="noreferrer"
          >{$t`See FUTO Cloud pricing on ${pricingUrl.host}`}</Link
        >
      </Text>
    {/if}
  </Stack>
</OnboardingStepLayout>
