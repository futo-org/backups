<script lang="ts">
  import Accordion from "$lib/components/ui/Accordion.svelte";
  import FormatStorageMonths from "$lib/components/util/FormatStorageMonths.svelte";
  import Suspense from "$lib/components/util/Suspense.svelte";
  import type { BillingDto } from "$lib/fetch-client";
  import { useBackends, useBillableBytes } from "$lib/services/backend.service";
  import {
    isBillingUnavailable,
    useBilling,
  } from "$lib/services/billing.service";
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
  import { plural, t } from "svelte-i18n-lingui";

  const billingQuery = useBilling();
  const backendsQuery = useBackends();
  const billableBytes = useBillableBytes();

  const webUrl = $derived(
    backendsQuery.data?.find(({ type }) => type === "yucca")?.webUrl,
  );
  const webLink = (path: string) =>
    webUrl ? new URL(path, webUrl).href : undefined;

  const isOpen = (billing: BillingDto) =>
    billing.status === "active" ||
    (!billing.payer && billing.inactiveReason === "payment_failed");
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

{#if !isBillingUnavailable(billingQuery.error)}
  <Accordion
    title={$t`Billing`}
    subtitle={$t`Manage your FUTO Backups subscription and billing.`}
    icon={mdiCreditCardOutline}
  >
    <Suspense query={billingQuery}>
      {#snippet children(billing)}
        <Stack gap={4} class="pt-2">
              {#if !billing.enabled}
                <Alert
                  color="info"
                  title={$t`FUTO Backups is free during the beta.`}
                />
              {/if}

              {#if billing.enabled && billing.startsAt && new Date(billing.startsAt) > new Date()}
                <Alert
                  color="info"
                  title={$t`Billing starts on ${formatDate(billing.startsAt)} (UTC). Your storage is free until then.`}
                />
              {/if}

              {#if billing.enabled && billing.payer}
                {#if !billing.payer.backupsAllowed}
                  <Alert
                    color="danger"
                    title={$t`We paused your backups and restores, and kept your data. Ask ${billing.payer.name} to fix billing for your family.`}
                  />
                {:else}
                  <Alert
                    color="info"
                    title={$t`${billing.payer.name} pays for your storage.`}
                  >
                    <Text
                      >{$t`Your backups are part of ${billing.payer.name}'s family plan.`}</Text
                    >
                  </Alert>
                {/if}
              {:else if billing.enabled && billing.status === "active" && billing.paymentFailedAt}
                <Alert
                  color="warning"
                  title={$plural(billing.gracePeriodDays, {
                    one: "Your last payment failed. We pause backups # day after a failed payment. Update your payment details to keep backing up.",
                    other:
                      "Your last payment failed. We pause backups # days after a failed payment. Update your payment details to keep backing up.",
                  })}
                />
              {:else if billing.enabled && billing.inactiveReason === "payment_failed"}
                <Alert
                  color="danger"
                  title={$t`A payment failed, so we paused your backups and restores. Your data is kept for ${billing.retentionDays} days without payment. Update your payment details to resume.`}
                />
              {:else if billing.enabled && !isOpen(billing) && billing.required && billing.activeBackups > 0}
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

              {#if billing.enabled && isOpen(billing) && billing.estimate}
                <Field
                  label={$t`Estimated so far`}
                  color="primary"
                  readOnly
                >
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


          {#if billing.enabled}
            <HStack wrap class="justify-end">
              {#if billing.payer}
                {@render webButton($t`Go to Family`, "/dashboard/family")}
              {:else if isOpen(billing)}
                {#if (billing.status === "active" && billing.paymentFailedAt !== null) || billing.inactiveReason === "payment_failed"}
                  {@render webButton(
                    $t`Fix payment details`,
                    "/dashboard/billing",
                  )}
                {:else}
                  {@render webButton(
                    $t`Manage billing`,
                    "/dashboard/billing",
                  )}
                {/if}
              {:else}
                {@render webButton($t`Subscribe`, "/dashboard/billing")}
              {/if}
            </HStack>
          {/if}
        </Stack>
      {/snippet}
    </Suspense>
  </Accordion>
{/if}
