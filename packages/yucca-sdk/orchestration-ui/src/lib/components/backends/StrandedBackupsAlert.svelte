<script lang="ts">
  import {
    handleStartYuccaLogin,
    useBackends,
  } from "$lib/services/backend.service";
  import { Alert, Button, HStack, Stack, Text } from "@immich/ui";
  import { plural, t } from "svelte-i18n-lingui";

  const { class: className }: { class?: string } = $props();

  const query = useBackends();

  const count = $derived(
    query.data?.find((backend) => backend.type === "yucca")
      ?.strandedRepositoryCount ?? 0,
  );
</script>

{#if count > 0}
  <Alert
    color="warning"
    class={className}
    title={$plural(count, {
      one: "# backup is still on another connection",
      other: "# backups are still on another connection",
    })}
  >
    <Stack gap={3}>
      <Text size="small">
        {$plural(count, {
          one: "The last login could not move it onto this server's connection in your FUTO Backups account, so it is listed under another one there. Log in again to retry.",
          other:
            "The last login could not move them onto this server's connection in your FUTO Backups account, so they are listed under another one there. Log in again to retry.",
        })}
      </Text>
      <HStack gap={2}>
        <Button
          size="small"
          shape="round"
          color="primary"
          onclick={() => handleStartYuccaLogin()}
        >
          {$t`Log in again`}
        </Button>
      </HStack>
    </Stack>
  </Alert>
{/if}
