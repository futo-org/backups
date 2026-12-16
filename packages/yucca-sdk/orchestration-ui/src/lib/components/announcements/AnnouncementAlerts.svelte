<script lang="ts">
  import { useAnnouncements } from "$lib/services/announcement.service.svelte";
  import { Alert, Button, HStack, Stack, Text } from "@immich/ui";

  const { class: className }: { class?: string } = $props();

  const announcements = useAnnouncements();
</script>

{#if announcements.visible.length > 0}
  <Stack gap={2} class={className}>
    {#each announcements.visible as announcement (announcement.id)}
      <Alert
        color={announcement.severity}
        title={announcement.title}
        controlled
        onClose={announcement.dismissable
          ? () => announcements.dismiss(announcement)
          : undefined}
      >
        <Stack gap={3}>
          <Text size="small" class="whitespace-pre-line">{announcement.body}</Text>
          {#if announcement.link}
            <HStack gap={2}>
              <Button
                href={announcement.link.url}
                target="_blank"
                rel="noopener noreferrer"
                size="small"
                shape="round"
                color="primary"
              >
                {announcement.link.label}
              </Button>
            </HStack>
          {/if}
        </Stack>
      </Alert>
    {/each}
  </Stack>
{/if}
