<script lang="ts">
  import {
    addTestingGroupMembers,
    listUsers,
    type TestingGroupMembersAddResponseDto,
    type UserDto,
  } from '$lib/api/fetch-client';
  import { handleError } from '$lib/utils/handle-error';
  import { Badge, Field, FormModal, IconButton, Input, LoadingSpinner, Switch, Text } from '@immich/ui';
  import { mdiAccountPlusOutline, mdiAccountSearchOutline, mdiClose } from '@mdi/js';

  type Props = {
    groupId: string;
    groupName: string;
    memberIds: string[];
    onClose: (result?: TestingGroupMembersAddResponseDto) => void;
  };

  const { groupId, groupName, memberIds, onClose }: Props = $props();

  let search = $state('');
  let results = $state<UserDto[]>([]);
  let searching = $state(false);
  let picked = $state<UserDto[]>([]);
  let notify = $state(true);

  $effect(() => {
    const q = search.trim();
    results = [];
    searching = false;
    if (!q) {
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      searching = true;
      try {
        const page = await listUsers({ q, limit: '8' });
        if (!cancelled) {
          results = page.items;
        }
      } catch (error) {
        if (!cancelled) {
          handleError(error, 'User search failed');
        }
      } finally {
        if (!cancelled) {
          searching = false;
        }
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  });

  const pick = (user: UserDto) => {
    if (!picked.some(({ id }) => id === user.id)) {
      picked = [...picked, user];
    }
    search = '';
  };

  const unpick = (id: string) => {
    picked = picked.filter((user) => user.id !== id);
  };

  const onSubmit = async () => {
    try {
      onClose(await addTestingGroupMembers(groupId, { userIds: picked.map(({ id }) => id), notify }));
    } catch (error) {
      handleError(error, 'Failed to add members');
    }
  };
</script>

<FormModal
  title="Add members to {groupName}"
  icon={mdiAccountPlusOutline}
  submitText={picked.length > 0 ? `Add ${picked.length}` : 'Add'}
  disabled={picked.length === 0}
  {onClose}
  {onSubmit}
>
  <div class="flex flex-col gap-4">
    <Field label="Users" description="Search by email, name or exact sub.">
      <div class="relative">
        <Input bind:value={search} leadingIcon={mdiAccountSearchOutline} placeholder="Search users…" />
        {#if search.trim()}
          <div
            class="absolute z-10 mt-1 max-h-72 w-full overflow-auto rounded-xl border border-gray-300 bg-light shadow-lg dark:border-gray-700"
          >
            {#if searching && results.length === 0}
              <div class="flex justify-center p-3"><LoadingSpinner size="small" /></div>
            {:else if results.length === 0}
              <Text size="small" color="muted" class="p-3">No users match.</Text>
            {:else}
              {#each results as user (user.id)}
                <button
                  type="button"
                  class="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-subtle"
                  onclick={() => pick(user)}
                >
                  <span class="min-w-0">
                    <span class="block truncate text-sm">{user.email}</span>
                    <span class="block truncate text-xs text-muted">{user.name}</span>
                  </span>
                  {#if user.disabled}<Badge size="tiny" color="warning">disabled</Badge>{/if}
                  {#if memberIds.includes(user.id)}<Badge size="tiny" color="secondary">member</Badge>{/if}
                  {#if picked.some(({ id }) => id === user.id)}<Badge size="tiny" color="success">added</Badge>{/if}
                </button>
              {/each}
            {/if}
          </div>
        {/if}
      </div>
    </Field>
    {#if picked.length > 0}
      <div class="-mt-2 flex flex-wrap gap-2">
        {#each picked as user (user.id)}
          <span class="inline-flex items-center gap-1 rounded-full bg-subtle py-0.5 pr-1 pl-3 text-sm">
            {user.email}
            <IconButton
              icon={mdiClose}
              aria-label="Remove {user.email}"
              size="tiny"
              variant="ghost"
              color="secondary"
              shape="round"
              onclick={() => unpick(user.id)}
            />
          </span>
        {/each}
      </div>
    {/if}
    <Field
      label="Email them"
      description="Sends each newly added member a short welcome email. Existing members and disabled accounts are skipped."
    >
      <Switch bind:checked={notify} />
    </Field>
  </div>
</FormModal>
