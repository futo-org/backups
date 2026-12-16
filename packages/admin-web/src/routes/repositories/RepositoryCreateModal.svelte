<script lang="ts">
  import {
    createRepository,
    listUsers,
    type RepositoryAdminDto,
    type RepositoryCreateRequestDto,
    type UserDto,
  } from '$lib/api/fetch-client';
  import { handleError } from '$lib/utils/handle-error';
  import { Field, FormModal, Input, ListButton, Select, Switch, Text } from '@immich/ui';
  import { mdiDatabasePlusOutline, mdiMagnify } from '@mdi/js';
  import { onDestroy, untrack } from 'svelte';

  type ConnectionType = NonNullable<RepositoryCreateRequestDto['connectionType']>;

  type Props = {
    userId?: string;
    onClose: (repository?: RepositoryAdminDto) => void;
  };

  const { userId: initialUserId, onClose }: Props = $props();

  const SEARCH_DEBOUNCE_MS = 300;

  const connectionTypes: ConnectionType[] = ['restic', 'immich', 'standalone', 'macos', 'windows', 'linux'];

  let name = $state('');
  let ownerId = $state(untrack(() => initialUserId ?? ''));
  let ownerEmail = $state<string>();
  let search = $state('');
  let results = $state<UserDto[]>([]);
  let connectionType = $state<ConnectionType>('restic');
  let site = $state('');
  let worm = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let searchGeneration = 0;

  onDestroy(() => {
    clearTimeout(timer);
    searchGeneration++;
  });

  const searchUsers = async (generation: number) => {
    const q = search.trim();
    try {
      const { items } = await listUsers({ q, limit: '8' });
      if (generation === searchGeneration) {
        results = items;
      }
    } catch (error) {
      if (generation === searchGeneration) {
        handleError(error, 'Failed to search users');
      }
    }
  };

  const onSearchInput = (event: Event) => {
    clearTimeout(timer);
    const generation = ++searchGeneration;
    if (!(event.currentTarget as HTMLInputElement).value.trim()) {
      results = [];
      return;
    }
    timer = setTimeout(() => void searchUsers(generation), SEARCH_DEBOUNCE_MS);
  };

  const selectOwner = (user: UserDto) => {
    clearTimeout(timer);
    searchGeneration++;
    ownerId = user.id;
    ownerEmail = user.email;
    search = '';
    results = [];
  };

  const onSubmit = async () => {
    const owner = ownerId.trim();
    try {
      const { repository } = await createRepository({
        name: name.trim(),
        userId: owner || undefined,
        connectionType: owner ? connectionType : undefined,
        site: site.trim() || undefined,
        worm,
      });
      onClose(repository);
    } catch (error) {
      handleError(error, 'Failed to create the repository');
    }
  };
</script>

<FormModal
  title="Create repository"
  icon={mdiDatabasePlusOutline}
  submitText="Create"
  disabled={!name.trim()}
  {onClose}
  {onSubmit}
>
  <div class="flex flex-col gap-4">
    <Field label="Name" required>
      <Input bind:value={name} placeholder="photos" />
    </Field>

    <Field
      label="Owner"
      description="Search for a user, or paste their ID below. Leave both empty to create it under the admin service user, on its 'admin' restic connection."
    >
      <Input
        type="search"
        bind:value={search}
        oninput={onSearchInput}
        leadingIcon={mdiMagnify}
        placeholder="Search by email or name"
      />
      {#if results.length > 0}
        <div class="mt-2 flex flex-col">
          {#each results as user (user.id)}
            <ListButton onclick={() => selectOwner(user)}>
              <div class="flex flex-col items-start text-start">
                <span>{user.email}</span>
                <Text size="tiny" color="muted">{user.name}</Text>
              </div>
            </ListButton>
          {/each}
        </div>
      {/if}
    </Field>

    <Field label="Owner user ID" description={ownerEmail ? `Selected: ${ownerEmail}` : undefined}>
      <Input
        bind:value={ownerId}
        oninput={() => (ownerEmail = undefined)}
        placeholder="00000000-0000-0000-0000-000000000000"
      />
    </Field>

    {#if ownerId.trim()}
      <Field
        label="Connection type"
        description="The repository joins the owner's existing connection of this type, which is created if missing."
      >
        <Select bind:value={connectionType} options={connectionTypes} />
      </Field>
    {/if}

    <Field label="Site" description="Internal site code. Leave empty for the topology's default site.">
      <Input bind:value={site} />
    </Field>

    <Field
      label="WORM"
      description="Write once, read many: restic URLs minted for it cannot overwrite or delete data (except locks)."
    >
      <Switch bind:checked={worm} />
    </Field>
  </div>
</FormModal>
