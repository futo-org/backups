<script lang="ts">
  import { goto, invalidateAll } from "$app/navigation";
  import { handleError } from "$lib/utils/handle-error";
  import { StackList, StackListItem } from "@futo-org/backups-orchestrator-ui";
  import {
    deleteWebhookEndpoint,
    rotateWebhookEndpointSecret,
    updateWebhookEndpoint,
    type WebhookEndpointDto,
  } from "@futo-org/backups-api-client";
  import {
    Button,
    Icon,
    Text,
    modalManager,
    toastManager,
    type ActionItem,
  } from "@immich/ui";
  import {
    mdiDeleteOutline,
    mdiKeyChange,
    mdiPauseCircleOutline,
    mdiPencilOutline,
    mdiPlayCircleOutline,
    mdiPlus,
    mdiWebhook,
  } from "@mdi/js";
  import { t } from "svelte-i18n-lingui";
  import WebhookEndpointModal from "./WebhookEndpointModal.svelte";
  import WebhookSecretModal from "./WebhookSecretModal.svelte";
  import WebhookStatusBadge from "./WebhookStatusBadge.svelte";
  import { WEBHOOK_EVENTS } from "./webhook-events";

  type Props = {
    endpoints: WebhookEndpointDto[];
  };

  const { endpoints }: Props = $props();

  const MAX_ENDPOINTS = 10;

  const nameOf = (endpoint: WebhookEndpointDto) =>
    endpoint.description || new URL(endpoint.url).host;

  const eventSummary = (endpoint: WebhookEndpointDto) =>
    WEBHOOK_EVENTS.filter(({ type }) => endpoint.eventTypes.includes(type))
      .map(({ title }) => $t(title))
      .join(", ");

  const add = async () => {
    const created = await modalManager.show(WebhookEndpointModal, {});
    if (!created || !("secret" in created)) {
      return;
    }
    await modalManager.show(WebhookSecretModal, { secret: created.secret });
    try {
      await invalidateAll();
    } catch (error) {
      handleError(error, $t`Unable to refresh your webhooks.`);
    }
  };

  const run = async (action: () => Promise<unknown>, failure: string) => {
    try {
      await action();
      await invalidateAll();
    } catch (error) {
      handleError(error, failure);
    }
  };

  const actionsFor = (endpoint: WebhookEndpointDto): ActionItem[] => [
    {
      title: $t`Edit`,
      icon: mdiPencilOutline,
      onAction: async () => {
        if (await modalManager.show(WebhookEndpointModal, { endpoint })) {
          await invalidateAll();
        }
      },
    },
    endpoint.enabled
      ? {
          title: $t`Pause`,
          icon: mdiPauseCircleOutline,
          onAction: () =>
            run(
              () => updateWebhookEndpoint(endpoint.id, { enabled: false }),
              $t`Unable to pause this webhook.`,
            ),
        }
      : {
          title: $t`Resume`,
          icon: mdiPlayCircleOutline,
          onAction: () =>
            run(
              () => updateWebhookEndpoint(endpoint.id, { enabled: true }),
              $t`Unable to resume this webhook.`,
            ),
        },
    {
      title: $t`Rotate secret`,
      icon: mdiKeyChange,
      onAction: async () => {
        const confirmed = await modalManager.showDialog({
          title: $t`Rotate the signing secret?`,
          prompt: $t`The current secret keeps working for 24 hours, then only the new one does.`,
          confirmText: $t`Rotate`,
        });
        if (!confirmed) {
          return;
        }
        try {
          const { secret } = await rotateWebhookEndpointSecret(endpoint.id);
          await modalManager.show(WebhookSecretModal, {
            secret,
            rotated: true,
          });
        } catch (error) {
          handleError(error, $t`Unable to rotate the signing secret.`);
        }
      },
    },
    {
      title: $t`Delete`,
      icon: mdiDeleteOutline,
      color: "danger",
      onAction: async () => {
        const confirmed = await modalManager.showDialog({
          title: $t({
            message: 'Delete "{name}"?',
            values: { name: nameOf(endpoint) },
          }),
          prompt: $t`No more events are sent to it, and its delivery log is deleted.`,
          confirmText: $t`Delete`,
          confirmColor: "danger",
        });
        if (!confirmed) {
          return;
        }
        await run(
          async () => {
            await deleteWebhookEndpoint(endpoint.id);
            toastManager.success(
              $t({
                message: 'Deleted webhook "{name}"',
                values: { name: nameOf(endpoint) },
              }),
            );
          },
          $t`Unable to delete this webhook.`,
        );
      },
    },
  ];
</script>

<StackList>
  {#snippet title()}
    {$t`Webhooks`}
  {/snippet}

  {#snippet action()}
    <Button
      size="small"
      variant="ghost"
      leadingIcon={mdiPlus}
      disabled={endpoints.length >= MAX_ENDPOINTS}
      onclick={add}>{$t`Add webhook`}</Button
    >
  {/snippet}

  {#each endpoints as endpoint (endpoint.id)}
    <StackListItem
      title={nameOf(endpoint)}
      actions={actionsFor(endpoint)}
      onclick={() => goto(`/dashboard/notifications/webhooks/${endpoint.id}`)}
    >
      {#snippet icon()}
        <Icon icon={mdiWebhook} />
      {/snippet}

      <span class="font-mono break-all">{endpoint.url}</span>
      <br />
      {eventSummary(endpoint)}

      {#snippet trailing()}
        <WebhookStatusBadge {endpoint} />
      {/snippet}
    </StackListItem>
  {:else}
    <div class="p-4">
      <Text color="muted"
        >{$t`No webhooks yet. Add one to send backup events to your own automation or monitoring.`}</Text
      >
    </div>
  {/each}
</StackList>
