<script lang="ts">
  import { handleError } from "$lib/utils/handle-error";
  import {
    sendWebhookTest,
    type WebhookDeliveryDto,
  } from "@futo-org/backups-api-client";
  import { Button, toastManager } from "@immich/ui";
  import { mdiSendOutline } from "@mdi/js";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    endpointId: string;
    onSent?: (delivery: WebhookDeliveryDto) => void;
  };

  const { endpointId, onSent }: Props = $props();

  let sending = $state(false);

  const send = async () => {
    sending = true;
    try {
      const delivery = await sendWebhookTest(endpointId);
      if (delivery.status === "succeeded") {
        toastManager.success(
          $t({
            message: "Test event delivered (HTTP {status})",
            values: { status: delivery.responseStatus },
          }),
        );
      } else {
        toastManager.danger(
          $t({
            message: "Test event failed: {error}",
            values: { error: delivery.error ?? "" },
          }),
        );
      }
      onSent?.(delivery);
    } catch (error) {
      handleError(error, $t`Unable to send a test event.`);
    } finally {
      sending = false;
    }
  };
</script>

<Button
  size="small"
  variant="ghost"
  leadingIcon={mdiSendOutline}
  loading={sending}
  disabled={sending}
  onclick={send}>{$t`Send test event`}</Button
>
