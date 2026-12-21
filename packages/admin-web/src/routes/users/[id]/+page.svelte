<script lang="ts">
  import { goto } from '$app/navigation';
  import { deleteUser, getUser, updateUser, type UserDto, type UserGetResponseDto } from '$lib/api/fetch-client';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { handleError } from '$lib/utils/handle-error';
  import { Button, modalManager, toastManager } from '@immich/ui';
  import {
    mdiAccountCancelOutline,
    mdiAccountCheckOutline,
    mdiDeleteForeverOutline,
    mdiDeleteOutline,
    mdiEmailOutline,
  } from '@mdi/js';
  import { HttpError } from '@oazapfts/runtime';
  import type { PageProps } from './$types';
  import UserFreeStorageSection from './UserFreeStorageSection.svelte';
  import UserBillingSection from './UserBillingSection.svelte';
  import UserConnectionsSection from './UserConnectionsSection.svelte';
  import UserDeleteAccountModal from './UserDeleteAccountModal.svelte';
  import UserDiscordSection from './UserDiscordSection.svelte';
  import UserFamilySection from './UserFamilySection.svelte';
  import UserFeaturesSection from './UserFeaturesSection.svelte';
  import UserProfileSection from './UserProfileSection.svelte';
  import UserRepositoriesSection from './UserRepositoriesSection.svelte';
  import UserSessionsSection from './UserSessionsSection.svelte';
  import UserSupportLogsSection from './UserSupportLogsSection.svelte';

  const { params }: PageProps = $props();

  let detail = $state<UserGetResponseDto | null>(null);
  let notFound = $state(false);
  let failed = $state(false);
  let sessionsVersion = $state(0);
  let busy = $state(false);

  const load = async (id: string) => {
    detail = null;
    notFound = false;
    failed = false;
    try {
      const result = await getUser(id);
      if (id === params.id) {
        detail = result;
      }
    } catch (error) {
      if (id !== params.id) {
        return;
      }
      if (error instanceof HttpError && error.status === 404) {
        notFound = true;
      } else {
        failed = true;
        handleError(error, 'Failed to load the user');
      }
    }
  };

  $effect(() => {
    void load(params.id);
  });

  const label = (user: UserDto) => user.email || user.name || user.sub;

  const setDisabled = async (user: UserDto, disabled: boolean) => {
    const confirmed = await modalManager.showDialog(
      disabled
        ? {
            title: 'Disable user',
            prompt: `Disable ${label(user)}? Every session they have is revoked and they can no longer sign in.`,
            confirmText: 'Disable',
            confirmColor: 'danger',
          }
        : {
            title: 'Enable user',
            prompt: `Enable ${label(user)}? They can sign in again.`,
            confirmText: 'Enable',
          },
    );
    if (!confirmed || !detail) {
      return;
    }
    busy = true;
    try {
      const response = await updateUser(user.id, { disabled });
      if (params.id === user.id && detail?.user.id === user.id) {
        detail.user = response.user;
        if (disabled) {
          sessionsVersion++;
        }
      }
      toastManager.success(disabled ? 'User disabled' : 'User enabled');
    } catch (error) {
      handleError(error, disabled ? 'Failed to disable the user' : 'Failed to enable the user');
    } finally {
      busy = false;
    }
  };

  const remove = async (user: UserDto) => {
    const confirmed = await modalManager.showDialog({
      title: 'Delete user',
      prompt: `Permanently delete ${label(user)}? This cannot be undone. Users who still own repositories cannot be deleted.`,
      confirmText: 'Delete',
      confirmColor: 'danger',
    });
    if (!confirmed) {
      return;
    }
    busy = true;
    try {
      await deleteUser(user.id);
      toastManager.success('User deleted');
      await goto('/users');
    } catch (error) {
      handleError(error, 'Failed to delete the user');
    } finally {
      busy = false;
    }
  };

  const removeAccount = async (user: UserDto) => {
    const isDone = await modalManager.show(UserDeleteAccountModal, { user });
    if (!isDone) {
      return;
    }
    toastManager.success('Account scheduled for deletion');
    sessionsVersion++;
    await load(user.id);
  };
</script>

{#if detail}
  {@const user = detail.user}
  <PageHeader
    title={label(user)}
    description={user.name && user.email ? user.name : undefined}
    back={{ href: '/users', label: 'Users' }}
  >
    {#snippet actions()}
      <Button
        leadingIcon={mdiEmailOutline}
        variant="outline"
        href="/email/compose?userIds={encodeURIComponent(user.id)}">Send email</Button
      >
      {#if user.disabled && !user.deletionRequestedAt}
        <Button
          leadingIcon={mdiAccountCheckOutline}
          variant="outline"
          disabled={busy}
          onclick={() => setDisabled(user, false)}>Enable</Button
        >
      {:else if !user.disabled}
        <Button
          leadingIcon={mdiAccountCancelOutline}
          variant="outline"
          color="warning"
          disabled={busy}
          onclick={() => setDisabled(user, true)}>Disable</Button
        >
      {/if}
      <Button leadingIcon={mdiDeleteOutline} color="danger" disabled={busy} onclick={() => remove(user)}>Delete</Button>
      <Button leadingIcon={mdiDeleteForeverOutline} color="danger" disabled={busy} onclick={() => removeAccount(user)}
        >Delete account & data</Button
      >
    {/snippet}
  </PageHeader>

  {#key user.id}
    <div class="grid gap-6 lg:grid-cols-2">
      <UserProfileSection {user} />
      <UserDiscordSection userId={user.id} bind:link={detail.discordLink} />
      {#key sessionsVersion}
        <UserSessionsSection userId={user.id} />
      {/key}
      <UserConnectionsSection userId={user.id} />
      <UserFamilySection userId={user.id} />
      <UserBillingSection userId={user.id} />
      <UserFreeStorageSection {user} class="lg:col-span-2" />
      <UserFeaturesSection userId={user.id} class="lg:col-span-2" />
      <UserRepositoriesSection userId={user.id} class="lg:col-span-2" />
      <UserSupportLogsSection userId={user.id} class="lg:col-span-2" />
    </div>
  {/key}
{:else if notFound}
  <PageHeader title="User not found" back={{ href: '/users', label: 'Users' }} />
  <EmptyState message="No user exists with ID {params.id}. It may have been deleted." />
{:else}
  <PageHeader title="User" back={{ href: '/users', label: 'Users' }} />
  <EmptyState loading={!failed} {failed} onRetry={() => load(params.id)} message="The user could not be loaded." />
{/if}
