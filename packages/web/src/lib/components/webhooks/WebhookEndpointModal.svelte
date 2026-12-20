<script lang="ts">
  import { handleError } from "$lib/utils/handle-error";
  import {
    createWebhookEndpoint,
    updateWebhookEndpoint,
    type WebhookEndpointDto,
    type WebhookEndpointSecretResponseDto,
    type WebhookEventType,
  } from "@futo-org/backups-api-client";
  import {
    Field,
    FormModal,
    Input,
    Label,
    Stack,
    Switch,
    Text,
  } from "@immich/ui";
  import { untrack } from "svelte";
  import { t } from "svelte-i18n-lingui";
  import { DEFAULT_WEBHOOK_EVENTS, WEBHOOK_EVENTS } from "./webhook-events";

  type Props = {
    endpoint?: WebhookEndpointDto;
    onClose: (
      result?: WebhookEndpointSecretResponseDto | WebhookEndpointDto,
    ) => void;
  };

  const { endpoint, onClose }: Props = $props();

  let url = $state(untrack(() => endpoint?.url ?? ""));
  let description = $state(untrack(() => endpoint?.description ?? ""));
  let selected = $state<WebhookEventType[]>(
    untrack(() =>
      endpoint ? [...endpoint.eventTypes] : [...DEFAULT_WEBHOOK_EVENTS],
    ),
  );
  let busy = $state(false);

  const trimmedUrl = $derived(url.trim());
  const validUrl = $derived(
    URL.canParse(trimmedUrl) &&
      ["https:", "http:"].includes(new URL(trimmedUrl).protocol),
  );

  const toggle = (type: WebhookEventType, checked: boolean) => {
    selected = checked
      ? [...selected, type]
      : selected.filter((value) => value !== type);
  };

  const onSubmit = async () => {
    busy = true;
    const body = {
      url: trimmedUrl,
      description: description.trim(),
      eventTypes: selected,
    };
    try {
      onClose(
        endpoint
          ? await updateWebhookEndpoint(endpoint.id, body)
          : await createWebhookEndpoint(body),
      );
    } catch (error) {
      handleError(error, $t`Unable to save the webhook.`);
    } finally {
      busy = false;
    }
  };
</script>

<FormModal
  title={endpoint ? $t`Edit webhook` : $t`Add webhook`}
  size="large"
  submitText={endpoint ? $t`Save` : $t`Add`}
  disabled={!validUrl || selected.length === 0 || busy}
  {onSubmit}
  onClose={() => {
    if (!busy) {
      onClose();
    }
  }}
>
  <Stack gap={6}>
    <Field
      label={$t`Endpoint URL`}
      description={$t`We send an HTTPS POST here, signed following the Standard Webhooks specification.`}
    >
      <Input
        bind:value={url}
        type="url"
        maxlength={2048}
        placeholder="https://example.com/webhooks/backups"
      />
    </Field>

    <Field
      label={$t`Description`}
      description={$t`Optional. Helps you tell webhooks apart.`}
    >
      <Input
        bind:value={description}
        maxlength={200}
        placeholder={$t`Home Assistant`}
      />
    </Field>

    <Stack gap={3}>
      <Stack gap={1}>
        <Label label={$t`Events`} />
        <Text color="muted" size="small"
          >{$t`Each event covers every backup of every connection.`}</Text
        >
      </Stack>
      {#each WEBHOOK_EVENTS as event (event.type)}
        <Field label={$t(event.title)} description={$t(event.description)}>
          <Switch
            checked={selected.includes(event.type)}
            onCheckedChange={(checked) => toggle(event.type, checked)}
          />
        </Field>
      {/each}
    </Stack>
  </Stack>
</FormModal>
