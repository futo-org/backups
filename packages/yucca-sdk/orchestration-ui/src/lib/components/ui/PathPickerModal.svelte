<script lang="ts">
  import { modalIcon } from "$lib/host";
  import StackList from "$lib/components/ui/StackList.svelte";
  import type { FilesystemListingResponseDto } from "$lib/fetch-client";
  import { getFileListing, handleGetFileListing } from "$lib/services/filesystem.service";
  import { FocusGroup } from "$lib/utils/focus";
  import {
    Button,
    FormModal,
    Heading,
    HStack,
    Icon,
    IconButton,
    ListButton,
    LoadingSpinner,
    Stack,
    Text,
  } from "@immich/ui";
  import {
    mdiArrowUp,
    mdiCheck,
    mdiClose,
    mdiFileOutline,
    mdiFolderOutline,
    mdiPlus,
  } from "@mdi/js";
  import { onMount } from "svelte";
  import { SvelteSet } from "svelte/reactivity";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    title: string;
    description?: string;
    initial?: string[];
    initialPath?: string;
    foldersOnly?: boolean;
    single?: boolean;
    allowEmpty?: boolean;
    handleGetListing?: (path?: string) => Promise<FilesystemListingResponseDto>;
    onSubmit: (paths: string[]) => void | Promise<void>;
    onClose: () => void;
  };

  let {
    title,
    description,
    initial = [],
    initialPath,
    foldersOnly = false,
    single = false,
    allowEmpty = false,
    handleGetListing,
    onSubmit,
    onClose,
  }: Props = $props();

  // svelte-ignore state_referenced_locally
  const selected = new SvelteSet(initial);
  let listing: FilesystemListingResponseDto | undefined = $state();
  const id = $props.id();
  const browseRows = new FocusGroup(`${id}-browse`);
  const removeSelectedButtons = new FocusGroup(`${id}-remove-selected`);

  const load = async (path?: string) => {
    listing = undefined;
    listing = await (handleGetListing ?? handleGetFileListing)(path);
  };

  const loadInitial = async () => {
    if (initialPath) {
      try {
        listing = await (handleGetListing ?? getFileListing)(initialPath);
        return;
      } catch {
        // A file or a since-removed folder can't be listed; start from the root instead.
      }
    }
    await load();
  };

  onMount(() => void loadInitial());

  const browse = async (path: string) => {
    await load(path);
    await browseRows.focusAt(0);
  };

  const removeSelected = (path: string, index: number) => {
    selected.delete(path);
    void removeSelectedButtons.focusAt(index, browseRows);
  };

  const sortedItems = $derived(
    listing
      ? [...listing.items].sort(
          (a, b) =>
            Number(b.isDirectory) - Number(a.isDirectory) ||
            a.path.localeCompare(b.path),
        )
      : [],
  );

  let submitting = $state(false);

  const nothingAdded = $derived(!single && !allowEmpty && selected.size === 0);

  const handleSubmit = async () => {
    if (submitting) return;
    submitting = true;
    try {
      await onSubmit([...selected]);
      onClose();
    } finally {
      submitting = false;
    }
  };

  const add = async (path: string) => {
    if (single) {
      if (submitting) return;
      submitting = true;
      try {
        await onSubmit([path]);
        onClose();
      } finally {
        submitting = false;
      }
    } else {
      selected.add(path);
    }
  };
</script>

<FormModal icon={modalIcon()}
  {title}
  size="large"
  submitText={$t`Save`}
  disabled={submitting || nothingAdded}
  onSubmit={handleSubmit}
  {onClose}
>
  <Stack gap={5}>
    {#if description}
      <Text color="secondary">{description}</Text>
    {/if}

    {#if !single}
      {#if selected.size > 0}
        <StackList>
          {#snippet title()}
            {$t`Selected paths`}
          {/snippet}
          {#each [...selected] as path, index (path)}
            <HStack gap={2} class="items-center px-4 py-3">
              <Text class="grow truncate" title={path}>{path}</Text>
              <IconButton
                icon={mdiClose}
                aria-label={$t({ message: "Remove {path}", values: { path } })}
                size="tiny"
                variant="ghost"
                {...removeSelectedButtons.attributes()}
                onclick={() => removeSelected(path, index)}
              />
            </HStack>
          {/each}
        </StackList>
      {:else}
        <Stack gap={2}>
          <Heading tag="h3" class="px-1" size="tiny">{$t`Selected paths`}</Heading>
          <Text color="muted" class="text-center py-6" role="status">
            {$t`Nothing added yet. Press + next to a folder to add it.`}
          </Text>
        </Stack>
      {/if}
    {/if}

    {#if !listing}
      <Stack gap={2}>
        <Heading tag="h3" class="px-1" size="tiny">{$t`Browse`}</Heading>
        <div class="py-6 flex justify-center">
          <LoadingSpinner />
        </div>
      </Stack>
    {:else}
      <StackList>
        {#snippet title()}
          {$t`Browse`}
        {/snippet}

        {@const currentSelected = selected.has(listing.path)}
        <HStack
          gap={2}
          class="items-center px-4 py-2 {currentSelected
            ? 'bg-primary/10'
            : 'bg-subtle'}"
        >
          <Icon icon={mdiFolderOutline} color="primary" class="shrink-0" />
          <Text class="min-w-0 grow truncate" title={listing.path}>
            {listing.path}
          </Text>
          {#if listing.parent && listing.parent !== listing.path}
            <IconButton
              icon={mdiArrowUp}
              aria-label={$t`Go up`}
              variant="ghost"
              color="secondary"
              class="shrink-0"
              {...browseRows.attributes()}
              onclick={() => browse(listing!.parent)}
            />
          {/if}
          {#if !single}
            <IconButton
              icon={currentSelected ? mdiCheck : mdiPlus}
              aria-label={currentSelected
                ? $t`This folder is added`
                : $t`Add this folder`}
              variant="ghost"
              color={currentSelected ? "primary" : "secondary"}
              class="shrink-0"
              disabled={currentSelected}
              onclick={() => add(listing!.path)}
            />
          {/if}
        </HStack>

        {#each sortedItems as item (item.path)}
          {#if item.isDirectory || !foldersOnly}
            {@const isSelected = selected.has(item.path)}
            {@const name = item.path.split(/[\\/]/).pop()}
            <div
              class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2 py-1 {isSelected
                ? 'bg-primary/10'
                : ''}"
            >
              {#if item.isDirectory}
                <ListButton
                  leadingIcon={mdiFolderOutline}
                  selectedIcon={false}
                  {...browseRows.attributes()}
                  onclick={() => browse(item.path)}
                  class="min-w-0 justify-start [&>*:first-child]:shrink-0"
                >
                  <span class="min-w-0 truncate" title={item.path}>{name}</span>
                </ListButton>
              {:else}
                <HStack gap={2} class="min-w-0 items-center px-2 py-2">
                  <Icon icon={mdiFileOutline} color="secondary" class="shrink-0" />
                  <Text
                    class="min-w-0 grow truncate"
                    color="secondary"
                    title={item.path}
                  >
                    {name}
                  </Text>
                </HStack>
              {/if}
              <IconButton
                icon={isSelected ? mdiCheck : mdiPlus}
                aria-label={isSelected
                  ? $t({ message: "{name} selected", values: { name } })
                  : single
                    ? $t({ message: "Select {name}", values: { name } })
                    : $t({ message: "Add {name}", values: { name } })}
                variant="ghost"
                color={isSelected ? "primary" : "secondary"}
                disabled={!single && isSelected}
                onclick={() => add(item.path)}
              />
            </div>
          {/if}
        {/each}

        {#if sortedItems.filter((item) => item.isDirectory || !foldersOnly).length === 0}
          {#if foldersOnly}
            <Stack class="items-center px-4 py-6">
              <Button variant="outline" onclick={() => add(listing!.path)}>
                {$t`Use this folder`}
              </Button>
            </Stack>
          {:else}
            <Text color="muted" class="text-center py-6">
              {$t`This folder is empty`}
            </Text>
          {/if}
        {/if}
      </StackList>
    {/if}
  </Stack>
</FormModal>
