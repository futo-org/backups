<script lang="ts">
  import SendTestEventButton from "$lib/components/webhooks/SendTestEventButton.svelte";
  import WebhookStatusBadge from "$lib/components/webhooks/WebhookStatusBadge.svelte";
  import { WEBHOOK_EVENTS } from "$lib/components/webhooks/webhook-events";
  import { handleError } from "$lib/utils/handle-error";
  import { RelativeTime, StackList } from "@futo-org/backups-orchestrator-ui";
  import {
    listWebhookDeliveries,
    type WebhookDeliveryDto,
  } from "@futo-org/backups-api-client";
  import {
    Alert,
    Badge,
    Breadcrumbs,
    Button,
    Code,
    Heading,
    HStack,
    Stack,
    Text,
  } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  const { data } = $props();

  let deliveries = $derived(data.deliveries.items);
  let nextCursor = $derived(data.deliveries.nextCursor);
  let loading = $state(false);
  let expanded = $state<string | null>(null);

  const endpoint = $derived(data.endpoint);
  const name = $derived(endpoint.description || new URL(endpoint.url).host);

  const eventTitle = (type: string) => {
    const event = WEBHOOK_EVENTS.find((candidate) => candidate.type === type);
    return event ? $t(event.title) : $t`Test event`;
  };

  const statusColor = (delivery: WebhookDeliveryDto) =>
    delivery.status === "succeeded"
      ? "success"
      : delivery.status === "failed"
        ? "danger"
        : "warning";

  const statusLabel = (delivery: WebhookDeliveryDto) =>
    delivery.status === "succeeded"
      ? $t`Delivered`
      : delivery.status === "failed"
        ? $t`Failed`
        : $t`Retrying`;

  const loadMore = async () => {
    if (!nextCursor) {
      return;
    }
    loading = true;
    try {
      const page = await listWebhookDeliveries(endpoint.id, {
        cursor: nextCursor,
      });
      deliveries = [...deliveries, ...page.items];
      nextCursor = page.nextCursor;
    } catch (error) {
      handleError(error, $t`Unable to load more deliveries.`);
    } finally {
      loading = false;
    }
  };

  const onSent = (delivery: WebhookDeliveryDto) => {
    deliveries = [delivery, ...deliveries];
  };
</script>

<svelte:head><title>{name} &middot; FUTO Backups</title></svelte:head>

<Stack gap={6}>
  <Stack gap={2}>
    <Breadcrumbs
      aria-label={$t`Breadcrumbs`}
      items={[
        { title: $t`Notifications`, href: "/dashboard/notifications" },
        { title: name },
      ]}
    />
    <HStack class="justify-between flex-wrap">
      <HStack>
        <Heading tag="h1" size="medium">{name}</Heading>
        <WebhookStatusBadge {endpoint} />
      </HStack>
      <SendTestEventButton endpointId={endpoint.id} {onSent} />
    </HStack>
    <Text color="muted" class="font-mono break-all">{endpoint.url}</Text>
  </Stack>

  {#if endpoint.disabledReason === "failing"}
    <Alert
      color="danger"
      title={$t`This webhook was disabled because every delivery failed for 5 days. Fix the receiver, then resume it from the notifications page.`}
    />
  {:else if endpoint.failingSince}
    <Alert color="warning">
      {$t`Deliveries have been failing since`}
      <RelativeTime time={endpoint.failingSince} />.
      {$t`After 5 days of failures, the webhook is disabled.`}
    </Alert>
  {/if}

  <StackList>
    {#snippet title()}
      {$t`Deliveries`}
    {/snippet}

    {#each deliveries as delivery (delivery.id)}
      <div class="px-5 py-4">
        <Stack gap={2}>
          <button
            type="button"
            class="flex w-full cursor-pointer flex-wrap items-center justify-between gap-2 text-start"
            aria-expanded={expanded === delivery.id}
            onclick={() =>
              (expanded = expanded === delivery.id ? null : delivery.id)}
          >
            <Stack gap={0}>
              <Text fontWeight="semi-bold"
                >{eventTitle(delivery.eventType)}</Text
              >
              <Text size="small" color="muted">
                <RelativeTime time={delivery.createdAt} />
                &middot;
                {$t({
                  message:
                    "{attempts, plural, one {# attempt} other {# attempts}}",
                  values: { attempts: delivery.attempts },
                })}
                {#if delivery.responseStatus}
                  &middot; HTTP {delivery.responseStatus}
                {/if}
                {#if delivery.error && delivery.status !== "succeeded"}
                  &middot; {delivery.error}
                {/if}
              </Text>
            </Stack>
            <Badge size="small" color={statusColor(delivery)}
              >{statusLabel(delivery)}</Badge
            >
          </button>

          {#if expanded === delivery.id}
            <Stack gap={2}>
              {#if delivery.status === "pending" && delivery.nextAttemptAt}
                <Text size="small" color="muted"
                  >{$t`Next attempt`}
                  <RelativeTime time={delivery.nextAttemptAt} /></Text
                >
              {/if}
              <Text size="small" color="muted"
                >webhook-id: <span class="font-mono">{delivery.messageId}</span
                ></Text
              >
              <Code class="block whitespace-pre-wrap break-all select-all"
                >{JSON.stringify(delivery.payload, null, 2)}</Code
              >
              {#if delivery.responseBody}
                <Text size="small" color="muted">{$t`Response`}</Text>
                <Code class="block whitespace-pre-wrap break-all"
                  >{delivery.responseBody}</Code
                >
              {/if}
            </Stack>
          {/if}
        </Stack>
      </div>
    {:else}
      <div class="p-4">
        <Text color="muted"
          >{$t`No deliveries yet. Send a test event to try the webhook.`}</Text
        >
      </div>
    {/each}
  </StackList>

  {#if nextCursor}
    <HStack class="justify-center">
      <Button variant="ghost" {loading} disabled={loading} onclick={loadMore}
        >{$t`Load older deliveries`}</Button
      >
    </HStack>
  {/if}
</Stack>
