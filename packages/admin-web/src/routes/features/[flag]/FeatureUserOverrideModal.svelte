<script lang="ts">
  import { listUsers, setUserFeature, type FeatureOverrideDto, type UserDto } from '$lib/api/fetch-client';
  import { handleError } from '$lib/utils/handle-error';
  import { Field, FormModal, Input, ListButton, Switch, Text } from '@immich/ui';
  import { mdiFlagOutline, mdiMagnify } from '@mdi/js';
  import { onDestroy, untrack } from 'svelte';

  type User = Pick<UserDto, 'id' | 'email'>;

  type Props = {
    flag: string;
    description?: string;
    user?: User;
    value: boolean;
    reason?: string;
    onClose: (override?: FeatureOverrideDto & { email: string }) => void;
  };

  const { flag, description, user: initialUser, value: initialValue, reason: initialReason, onClose }: Props = $props();

  const SEARCH_DEBOUNCE_MS = 300;

  let user = $state<User | undefined>(untrack(() => initialUser));
  let value = $state(untrack(() => initialValue));
  let reason = $state(untrack(() => initialReason ?? ''));
  let search = $state('');
  let results = $state<UserDto[]>([]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let searchGeneration = 0;

  onDestroy(() => {
    clearTimeout(timer);
    searchGeneration++;
  });

  const searchUsers = async (generation: number) => {
    try {
      const { items } = await listUsers({ q: search.trim(), limit: '8' });
      if (generation === searchGeneration) {
        results = items;
      }
    } catch (error) {
      if (generation === searchGeneration) {
        handleError(error, 'Failed to search users');
      }
    }
  };

  const onSearchInput = () => {
    clearTimeout(timer);
    const generation = ++searchGeneration;
    if (!search.trim()) {
      results = [];
      return;
    }
    timer = setTimeout(() => void searchUsers(generation), SEARCH_DEBOUNCE_MS);
  };

  const select = (candidate: UserDto) => {
    clearTimeout(timer);
    searchGeneration++;
    user = { id: candidate.id, email: candidate.email };
    search = '';
    results = [];
  };

  const onSubmit = async () => {
    if (!user) {
      return;
    }
    try {
      const trimmed = reason.trim();
      const override = await setUserFeature(user.id, flag, { value, ...(trimmed && { reason: trimmed }) });
      onClose({ ...override, email: user.email });
    } catch (error) {
      handleError(error, 'Failed to set the override');
    }
  };
</script>

<FormModal title="Override {flag}" icon={mdiFlagOutline} submitText="Save" disabled={!user} {onClose} {onSubmit}>
  <div class="flex flex-col gap-4">
    {#if initialUser}
      <Field label="User">
        <Text>{initialUser.email}</Text>
      </Field>
    {:else}
      <Field label="User" description={user ? `Selected: ${user.email}` : 'Search by email or name.'} required>
        <Input
          type="search"
          bind:value={search}
          oninput={onSearchInput}
          leadingIcon={mdiMagnify}
          placeholder="Search by email or name"
        />
        {#if results.length > 0}
          <div class="mt-2 flex flex-col">
            {#each results as candidate (candidate.id)}
              <ListButton onclick={() => select(candidate)}>
                <div class="flex flex-col items-start text-start">
                  <span>{candidate.email}</span>
                  <Text size="tiny" color="muted">{candidate.name}</Text>
                </div>
              </ListButton>
            {/each}
          </div>
        {/if}
      </Field>
    {/if}
    <Field label="Enabled" {description}>
      <Switch bind:checked={value} />
    </Field>
    <Field label="Reason" description="Optional; shown alongside the override.">
      <Input bind:value={reason} placeholder="e.g. beta tester" />
    </Field>
  </div>
</FormModal>
