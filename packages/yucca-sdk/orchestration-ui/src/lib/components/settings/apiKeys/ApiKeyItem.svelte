<script lang="ts">
  import StackListItem from "$lib/components/ui/StackListItem.svelte";
  import RelativeTime from "$lib/components/util/RelativeTime.svelte";
  import type { ApiKeyDto } from "$lib/fetch-client";
  import { getApiKeyActions } from "$lib/services/apiKey.service";
  import { Badge, Icon, Text } from "@immich/ui";
  import { mdiKeyVariant } from "@mdi/js";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    apiKey: ApiKeyDto;
  };

  const { apiKey }: Props = $props();

  const { Revoke } = $derived(getApiKeyActions(apiKey, $t));
</script>

<StackListItem title={apiKey.name} actions={[Revoke]}>
  {#snippet icon()}
    <Icon icon={mdiKeyVariant} />
  {/snippet}

  <Text class="font-mono" size="small">{apiKey.prefix}…</Text>

  {#snippet trailing()}
    {#if apiKey.lastUsedAt}
      <Badge size="tiny" color="success">
        {$t`Used`} <RelativeTime time={apiKey.lastUsedAt} />
      </Badge>
    {:else}
      <Badge size="tiny" color="secondary">{$t`Never used`}</Badge>
    {/if}

    <Badge size="tiny" color="secondary">
      {$t`Created`} <RelativeTime time={apiKey.createdAt} />
    </Badge>
  {/snippet}
</StackListItem>
