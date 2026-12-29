<script lang="ts">
  import type { UserDto } from '$lib/api/fetch-client';
  import CopyButton from '$lib/components/CopyButton.svelte';
  import { formatDateTime, formatRelative } from '$lib/utils/format';
  import UserStatusBadge from '../UserStatusBadge.svelte';
  import UserSection from './UserSection.svelte';

  type Props = { user: UserDto };

  const { user }: Props = $props();

  const fields = $derived([
    { label: 'ID', value: user.id, mono: true },
    { label: 'Subject', value: user.sub, mono: true },
    { label: 'Email', value: user.email, mono: false },
    { label: 'Name', value: user.name, mono: false },
  ]);
</script>

<UserSection title="Profile">
  <dl class="grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-4 gap-y-2 text-sm">
    {#each fields as field (field.label)}
      <dt class="text-gray-500 dark:text-gray-400">{field.label}</dt>
      <dd class="flex min-w-0 items-center gap-1">
        {#if field.value}
          <span class="break-all" class:font-mono={field.mono}>{field.value}</span>
          <CopyButton value={field.value} label="Copy {field.label.toLowerCase()}" />
        {:else}
          —
        {/if}
      </dd>
    {/each}
    <dt class="text-gray-500 dark:text-gray-400">Created</dt>
    <dd title={formatDateTime(user.createdAt)}>
      {formatRelative(user.createdAt)}
    </dd>
    <dt class="text-gray-500 dark:text-gray-400">Status</dt>
    <dd><UserStatusBadge disabled={user.disabled} deletionRequestedAt={user.deletionRequestedAt} /></dd>
  </dl>
</UserSection>
