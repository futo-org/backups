<script lang="ts">
  import StackListItem from "$lib/components/ui/StackListItem.svelte";
  import RelativeTime from "$lib/components/util/RelativeTime.svelte";
  import type { ResticEndpointDto } from "$lib/fetch-client";
  import {
    getResticEndpointActions,
    getResticEndpointUrl,
  } from "$lib/services/resticEndpoint.service";
  import { formatBytes } from "$lib/utils/format";
  import { Badge, Icon, Text } from "@immich/ui";
  import { mdiServerNetwork } from "@mdi/js";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    endpoint: ResticEndpointDto;
    baseUrl?: string;
  };

  const { endpoint, baseUrl }: Props = $props();

  const { RotateSecret, Delete } = $derived(
    getResticEndpointActions(endpoint, baseUrl, $t),
  );
</script>

<StackListItem title={endpoint.name} actions={[RotateSecret, Delete]}>
  {#snippet icon()}
    <Icon icon={mdiServerNetwork} />
  {/snippet}

  {#if baseUrl}
    <Text class="break-all font-mono" size="small"
      >{getResticEndpointUrl(baseUrl, endpoint.name)}</Text
    >
  {/if}

  {#snippet trailing()}
    {#if endpoint.appendOnly}
      <Badge size="tiny" color="info">{$t`Append-only`}</Badge>
    {/if}

    {#if endpoint.sizeBytes !== undefined}
      <Badge size="tiny" color="secondary"
        >{formatBytes(endpoint.sizeBytes)}</Badge
      >
    {/if}

    <Badge size="tiny" color="secondary">
      {$t`Created`} <RelativeTime time={endpoint.createdAt} />
    </Badge>
  {/snippet}
</StackListItem>
