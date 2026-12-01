<script lang="ts">
  import { unlinkUserDiscord, type UserDiscordLinkDto } from '$lib/api/fetch-client';
  import CopyButton from '$lib/components/CopyButton.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import { formatDateTime, formatRelative } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import { Button, modalManager, toastManager } from '@immich/ui';
  import { mdiLinkVariant, mdiLinkVariantOff } from '@mdi/js';
  import UserDiscordLinkModal from './UserDiscordLinkModal.svelte';
  import UserSection from './UserSection.svelte';

  type Props = { userId: string; link: UserDiscordLinkDto | null };

  let { userId, link = $bindable() }: Props = $props();

  const openLink = async () => {
    const result = await modalManager.show(UserDiscordLinkModal, {
      userId,
      link,
    });
    if (result) {
      link = result;
      toastManager.success('Discord account linked');
    }
  };

  const unlink = async () => {
    if (!link) {
      return;
    }
    const confirmed = await modalManager.showDialog({
      title: 'Unlink Discord',
      prompt: `Unlink the Discord account ${link.discordUsername || link.discordUserId}?`,
      confirmText: 'Unlink',
      confirmColor: 'danger',
    });
    if (!confirmed) {
      return;
    }
    try {
      await unlinkUserDiscord(userId);
      link = null;
      toastManager.success('Discord account unlinked');
    } catch (error) {
      handleError(error, 'Failed to unlink the Discord account');
    }
  };
</script>

<UserSection title="Discord">
  {#snippet actions()}
    <Button size="small" variant="outline" leadingIcon={mdiLinkVariant} onclick={openLink}
      >{link ? 'Change' : 'Link'}</Button
    >
    {#if link}
      <Button size="small" variant="outline" color="danger" leadingIcon={mdiLinkVariantOff} onclick={unlink}
        >Unlink</Button
      >
    {/if}
  {/snippet}
  {#if link}
    <dl class="grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-4 gap-y-2 text-sm">
      <dt class="text-gray-500 dark:text-gray-400">Username</dt>
      <dd>{link.discordUsername || '—'}</dd>
      <dt class="text-gray-500 dark:text-gray-400">User ID</dt>
      <dd class="flex min-w-0 items-center gap-1">
        <span class="font-mono break-all">{link.discordUserId}</span>
        <CopyButton value={link.discordUserId} label="Copy Discord user ID" />
      </dd>
      <dt class="text-gray-500 dark:text-gray-400">Linked</dt>
      <dd title={formatDateTime(link.createdAt)}>
        {formatRelative(link.createdAt)}
      </dd>
    </dl>
  {:else}
    <EmptyState message="No Discord account linked." />
  {/if}
</UserSection>
