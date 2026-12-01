<script lang="ts">
  import { Heading, Link, Text } from "@immich/ui";
  import type { Snippet } from "svelte";

  type Props = {
    title: string;
    description?: string;
    back?: { href: string; label: string };
    actions?: Snippet;
  };

  const { title, description, back, actions }: Props = $props();
</script>

<header
  class="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between"
>
  <div class="flex min-w-0 flex-col gap-1">
    {#if back}
      <Link href={back.href} class="text-sm">← {back.label}</Link>
    {/if}
    <Heading size="large" tag="h1" class="break-words">{title}</Heading>
    {#if description}
      <Text color="muted">{description}</Text>
    {/if}
  </div>
  {#if actions}
    <div class="flex flex-wrap gap-2">{@render actions()}</div>
  {/if}
</header>
