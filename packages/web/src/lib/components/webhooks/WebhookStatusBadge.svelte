<script lang="ts">
  import type { WebhookEndpointDto } from "@futo-org/backups-api-client";
  import { Badge } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    endpoint: WebhookEndpointDto;
  };

  const { endpoint }: Props = $props();
</script>

{#if endpoint.disabledReason === "failing"}
  <Badge size="small" color="danger">{$t`Disabled after failures`}</Badge>
{:else if !endpoint.enabled}
  <Badge size="small" color="secondary">{$t`Paused`}</Badge>
{:else if endpoint.failingSince}
  <Badge size="small" color="warning">{$t`Failing`}</Badge>
{:else}
  <Badge size="small" color="success">{$t`Active`}</Badge>
{/if}
