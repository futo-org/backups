<script lang="ts">
  import PathListField from "$lib/components/ui/PathListField.svelte";
  import StackList from "$lib/components/ui/StackList.svelte";
  import StackListItem from "$lib/components/ui/StackListItem.svelte";
  import { Button, HStack, IconButton, Input, Stack, Text } from "@immich/ui";
  import { mdiClose } from "@mdi/js";
  import type { SvelteSet } from "svelte/reactivity";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    paths: SvelteSet<string>;
    patterns: SvelteSet<string>;
  };

  const { paths, patterns }: Props = $props();

  let draft = $state("");

  const addPattern = () => {
    const pattern = draft.trim();
    if (!pattern) return;
    patterns.add(pattern);
    draft = "";
  };

  const onkeydown = (event: KeyboardEvent) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    addPattern();
  };
</script>

<Stack gap={2}>
  <div>
    <Text size="small" fontWeight="medium">{$t`Exclude`}</Text>
    <Text color="secondary" size="small" class="mt-1">
      {$t`Leave out files and folders inside your backup paths, or anything matching a pattern.`}
    </Text>
  </div>

  <PathListField
    {paths}
    addLabel={$t`Exclude more paths`}
    manageLabel={$t`Choose paths to exclude`}
    pickerTitle={$t`Exclude`}
    pickerDescription={$t`Select files and folders to leave out of this backup.`}
  />

  {#if patterns.size > 0}
    <StackList>
      {#each [...patterns] as pattern (pattern)}
        <StackListItem>
          <Text class="grow truncate font-mono" title={pattern}>{pattern}</Text>

          {#snippet trailing()}
            <IconButton
              icon={mdiClose}
              aria-label={$t({ message: "Remove {pattern}", values: { pattern } })}
              size="tiny"
              variant="ghost"
              onclick={() => patterns.delete(pattern)}
            />
          {/snippet}
        </StackListItem>
      {/each}
    </StackList>
  {/if}

  <HStack gap={2}>
    <Input
      bind:value={draft}
      class="grow"
      placeholder="node_modules, *.tmp, **/cache/**"
      aria-label={$t`Exclude pattern`}
      {onkeydown}
    />
    <Button size="small" variant="ghost" disabled={!draft.trim()} onclick={addPattern}>
      {$t`Add pattern`}
    </Button>
  </HStack>
  <Text color="muted" size="small">
    {$t`A name like node_modules matches at any depth. Patterns starting with / match from the root.`}
  </Text>
</Stack>
