<script lang="ts">
  import { goto } from '$app/navigation';
  import {
    deleteTestingGroup,
    getTestingGroup,
    removeTestingGroupMember,
    revokeTestingGroupInviteLink,
    type TestingGroupGetResponseDto,
    type TestingGroupInviteLinkDto,
    type TestingGroupMemberDto,
  } from '$lib/api/fetch-client';
  import CopyButton from '$lib/components/CopyButton.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import InviteStatusBadge from '$lib/components/InviteStatusBadge.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { formatDateTime, formatNumber, formatRelative } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import {
    Badge,
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    IconButton,
    Link,
    modalManager,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeading,
    TableRow,
    Text,
    toastManager,
  } from '@immich/ui';
  import {
    mdiAccountPlusOutline,
    mdiAccountRemoveOutline,
    mdiCancel,
    mdiDeleteOutline,
    mdiLinkVariantPlus,
    mdiPencilOutline,
  } from '@mdi/js';
  import { HttpError } from '@oazapfts/runtime';
  import TestingGroupFormModal from '../TestingGroupFormModal.svelte';
  import TestingGroupInviteLinkCreateModal from '../TestingGroupInviteLinkCreateModal.svelte';
  import TestingGroupMembersAddModal from '../TestingGroupMembersAddModal.svelte';
  import TestingGroupScope from '../TestingGroupScope.svelte';
  import type { PageProps } from './$types';

  const { params }: PageProps = $props();

  let detail = $state<TestingGroupGetResponseDto | null>(null);
  let notFound = $state(false);
  let failed = $state(false);

  const load = async (id: string) => {
    notFound = false;
    failed = false;
    try {
      const result = await getTestingGroup(id);
      if (id === params.id) {
        detail = result;
      }
    } catch (error) {
      if (id !== params.id) {
        return;
      }
      if (error instanceof HttpError && (error.status === 404 || error.status === 400)) {
        notFound = true;
      } else {
        failed = true;
        handleError(error, 'Failed to load the testing group');
      }
    }
  };

  $effect(() => {
    detail = null;
    void load(params.id);
  });

  const edit = async (current: TestingGroupGetResponseDto) => {
    const group = await modalManager.show(TestingGroupFormModal, { group: current.group });
    if (group) {
      current.group = group;
      toastManager.success('Testing group saved');
    }
  };

  const remove = async (current: TestingGroupGetResponseDto) => {
    const confirmed = await modalManager.showDialog({
      title: 'Delete testing group',
      prompt: `Delete ${current.group.name}? Its ${current.members.length} members lose the flags it grants and every invite link stops working.`,
      confirmText: 'Delete',
      confirmColor: 'danger',
    });
    if (!confirmed) {
      return;
    }
    try {
      await deleteTestingGroup(current.group.id);
      toastManager.success('Testing group deleted');
      await goto('/testing-groups');
    } catch (error) {
      handleError(error, 'Failed to delete the testing group');
    }
  };

  const createLink = async (current: TestingGroupGetResponseDto) => {
    const inviteLink = await modalManager.show(TestingGroupInviteLinkCreateModal, { groupId: current.group.id });
    if (inviteLink) {
      current.inviteLinks = [inviteLink, ...current.inviteLinks];
      toastManager.success('Invite link created');
    }
  };

  const revokeLink = async (current: TestingGroupGetResponseDto, link: TestingGroupInviteLinkDto) => {
    const confirmed = await modalManager.showDialog({
      title: 'Revoke invite link',
      prompt: `Revoke ${link.label ?? 'this link'}? Nobody can join with it anymore. Members who already joined stay in the group.`,
      confirmText: 'Revoke',
      confirmColor: 'danger',
    });
    if (!confirmed) {
      return;
    }
    try {
      const { inviteLink } = await revokeTestingGroupInviteLink(current.group.id, link.id);
      current.inviteLinks = current.inviteLinks.map((item) => (item.id === inviteLink.id ? inviteLink : item));
      toastManager.success('Invite link revoked');
    } catch (error) {
      handleError(error, 'Failed to revoke the invite link');
    }
  };

  const addMembers = async (current: TestingGroupGetResponseDto) => {
    const result = await modalManager.show(TestingGroupMembersAddModal, {
      groupId: current.group.id,
      groupName: current.group.name,
      memberIds: current.members.map((member) => member.userId),
    });
    if (result) {
      const emailed = result.notified > 0 ? `, ${formatNumber(result.notified)} emailed` : '';
      toastManager.success(`${formatNumber(result.added.length)} added${emailed}`);
      await load(current.group.id);
    }
  };

  const removeMember = async (current: TestingGroupGetResponseDto, member: TestingGroupMemberDto) => {
    const confirmed = await modalManager.showDialog({
      title: 'Remove member',
      prompt: `Remove ${member.email} from ${current.group.name}? They lose the flags it grants unless another group or an override gives them.`,
      confirmText: 'Remove',
      confirmColor: 'danger',
    });
    if (!confirmed) {
      return;
    }
    try {
      await removeTestingGroupMember(current.group.id, member.userId);
      current.members = current.members.filter((item) => item.userId !== member.userId);
      current.group.memberCount = current.members.length;
      toastManager.success('Member removed');
    } catch (error) {
      handleError(error, 'Failed to remove the member');
    }
  };
</script>

{#if detail}
  {@const current = detail}
  {@const group = current.group}
  <PageHeader
    title={group.name}
    description={group.description ?? undefined}
    back={{ href: '/testing-groups', label: 'Testing groups' }}
  >
    {#snippet actions()}
      <Button leadingIcon={mdiPencilOutline} variant="outline" onclick={() => edit(current)}>Edit</Button>
      <Button leadingIcon={mdiDeleteOutline} color="danger" onclick={() => remove(current)}>Delete</Button>
    {/snippet}
  </PageHeader>

  <div class="grid gap-6 lg:grid-cols-2">
    <Card>
      <CardHeader><CardTitle tag="h2">Scope</CardTitle></CardHeader>
      <CardBody>
        <dl class="grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-4 gap-y-2 text-sm">
          <dt class="text-gray-500 dark:text-gray-400">Configured</dt>
          <dd><TestingGroupScope {group} /></dd>
          <dt class="text-gray-500 dark:text-gray-400">Grants now</dt>
          <dd class="flex flex-wrap gap-1">
            {#each group.grantedFlags as flag (flag)}
              <Link href="/features/{flag}"
                ><Badge size="small" color="primary"><span class="font-mono">{flag}</span></Badge></Link
              >
            {:else}
              <Text size="small" color="muted" inline>No registered flag matches.</Text>
            {/each}
          </dd>
          <dt class="text-gray-500 dark:text-gray-400">Discord tester role</dt>
          <dd>{group.discordTesterRole ? 'Granted to linked members' : 'Not granted'}</dd>
          <dt class="text-gray-500 dark:text-gray-400">Members</dt>
          <dd>{formatNumber(group.memberCount)}</dd>
          <dt class="text-gray-500 dark:text-gray-400">Created</dt>
          <dd title={formatRelative(group.createdAt)}>{formatDateTime(group.createdAt)}</dd>
        </dl>
      </CardBody>
    </Card>

    <Card>
      <CardHeader>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <CardTitle tag="h2">Invite links</CardTitle>
          <Button size="small" leadingIcon={mdiLinkVariantPlus} onclick={() => createLink(current)}>Create link</Button>
        </div>
      </CardHeader>
      <CardBody>
        {#if current.inviteLinks.length === 0}
          <Text color="muted">No invite links yet. Signed-in users who open a link join the group.</Text>
        {:else}
          <div class="overflow-x-auto">
            <Table striped spacing="small">
              <TableHeader>
                <TableHeading>Link</TableHeading>
                <TableHeading>Uses</TableHeading>
                <TableHeading>Status</TableHeading>
                <TableHeading class="w-12"><span class="sr-only">Actions</span></TableHeading>
              </TableHeader>
              <TableBody>
                {#each current.inviteLinks as link (link.id)}
                  <TableRow>
                    <TableCell>
                      <div class="flex items-center gap-1">
                        <span class="break-all">{link.label ?? 'Untitled link'}</span>
                        <CopyButton value={link.inviteUrl} label="Copy invite link" />
                      </div>
                      <Text size="small" color="muted">
                        {link.expiresAt ? `Expires ${formatRelative(link.expiresAt)}` : 'Never expires'} · created
                        {formatRelative(link.createdAt)}
                      </Text>
                    </TableCell>
                    <TableCell>
                      {formatNumber(link.uses)} / {link.maxUses === null ? '∞' : formatNumber(link.maxUses)}
                    </TableCell>
                    <TableCell title={formatDateTime(link.revokedAt)}><InviteStatusBadge invite={link} /></TableCell>
                    <TableCell>
                      {#if !link.revokedAt}
                        <IconButton
                          icon={mdiCancel}
                          aria-label="Revoke {link.label ?? 'invite link'}"
                          variant="ghost"
                          color="danger"
                          size="small"
                          onclick={() => revokeLink(current, link)}
                        />
                      {/if}
                    </TableCell>
                  </TableRow>
                {/each}
              </TableBody>
            </Table>
          </div>
        {/if}
      </CardBody>
    </Card>

    <Card class="lg:col-span-2">
      <CardHeader>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <CardTitle tag="h2">Members</CardTitle>
          <Button size="small" leadingIcon={mdiAccountPlusOutline} onclick={() => addMembers(current)}
            >Add members</Button
          >
        </div>
      </CardHeader>
      <CardBody>
        {#if current.members.length === 0}
          <Text color="muted">Nobody is in this group yet.</Text>
        {:else}
          <div class="overflow-x-auto">
            <Table striped spacing="small">
              <TableHeader>
                <TableHeading>User</TableHeading>
                <TableHeading>Added by</TableHeading>
                <TableHeading>Added</TableHeading>
                <TableHeading class="w-12"><span class="sr-only">Actions</span></TableHeading>
              </TableHeader>
              <TableBody>
                {#each current.members as member (member.userId)}
                  <TableRow>
                    <TableCell class="break-all">
                      <Link href="/users/{member.userId}">{member.email}</Link>
                    </TableCell>
                    <TableCell class="break-all">
                      {#if member.inviteLinkId}
                        Invite link{member.inviteLinkLabel ? `: ${member.inviteLinkLabel}` : ''}
                      {:else}
                        {member.addedBy}
                      {/if}
                    </TableCell>
                    <TableCell title={formatDateTime(member.createdAt)}>{formatRelative(member.createdAt)}</TableCell>
                    <TableCell>
                      <IconButton
                        icon={mdiAccountRemoveOutline}
                        aria-label="Remove {member.email}"
                        variant="ghost"
                        color="danger"
                        size="small"
                        onclick={() => removeMember(current, member)}
                      />
                    </TableCell>
                  </TableRow>
                {/each}
              </TableBody>
            </Table>
          </div>
        {/if}
      </CardBody>
    </Card>
  </div>
{:else if notFound}
  <PageHeader title="Testing group not found" back={{ href: '/testing-groups', label: 'Testing groups' }} />
  <EmptyState message="No testing group exists with ID {params.id}." />
{:else}
  <PageHeader title="Testing group" back={{ href: '/testing-groups', label: 'Testing groups' }} />
  <EmptyState
    loading={!failed}
    {failed}
    onRetry={() => load(params.id)}
    message="The testing group could not be loaded."
  />
{/if}
