<script lang="ts">
  import { invalidateAll } from "$app/navigation";
  import { handleError } from "$lib/utils/handle-error";
  import { StackList, StackListItem } from "@futo-org/backups-orchestrator-ui";
  import {
    createFamilyInvite,
    leaveFamily,
    removeFamilyMember,
    revokeFamilyInvite,
    type FamilyInviteDto,
    type FamilyMemberDto,
  } from "@futo-org/backups-api-client";
  import FormatBytes from "$lib/components/FormatBytes.svelte";
  import {
    Alert,
    Badge,
    Button,
    Field,
    Heading,
    HStack,
    Icon,
    IconButton,
    Input,
    Stack,
    Text,
    modalManager,
    toastManager,
    type ActionItem,
  } from "@immich/ui";
  import {
    mdiAccount,
    mdiAccountRemoveOutline,
    mdiContentCopy,
    mdiEmailOutline,
    mdiEmailRemoveOutline,
  } from "@mdi/js";
  import { t } from "svelte-i18n-lingui";

  const { data } = $props();

  const family = $derived(data.family);
  const owner = $derived(family.members.find((member) => member.isOwner));

  let email = $state("");
  let busy = $state(false);
  let shared = $state<{
    id: string;
    email: string;
    url: string;
    emailSent: boolean;
  } | null>(null);
  const pendingShare = $derived(
    family.invites.some((pending) => pending.id === shared?.id) ? shared : null,
  );

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toastManager.success($t`Copied to clipboard`);
    } catch {
      toastManager.danger($t`Unable to copy to clipboard`);
    }
  };

  const invite = async (event: SubmitEvent) => {
    event.preventDefault();
    const address = email.trim();
    if (!address) {
      return;
    }
    busy = true;
    try {
      const { invite, inviteUrl } = await createFamilyInvite({
        email: address,
      });
      shared = {
        id: invite.id,
        email: invite.email,
        url: inviteUrl,
        emailSent: invite.emailSent,
      };
      email = "";
      await invalidateAll();
    } catch (error) {
      handleError(error, $t`Unable to send the invite.`);
    } finally {
      busy = false;
    }
  };

  const confirmThen = async (
    dialog: { title: string; prompt: string; confirmText: string },
    action: () => Promise<unknown>,
    failure: string,
  ) => {
    const confirmed = await modalManager.showDialog({
      ...dialog,
      confirmColor: "danger",
    });
    if (!confirmed) {
      return;
    }
    try {
      await action();
      await invalidateAll();
    } catch (error) {
      handleError(error, failure);
    }
  };

  const removeAction = (member: FamilyMemberDto): ActionItem => ({
    title: $t`Remove from family`,
    icon: mdiAccountRemoveOutline,
    color: "danger",
    $if: () => family.isOwner && !member.isOwner,
    onAction: () =>
      confirmThen(
        {
          title: $t`Remove ${member.name}`,
          prompt: data.required
            ? $t`${member.name} keeps their account and backups, but you stop paying for their storage. We pause their backups and restores until they subscribe. They cannot join a family again for ${data.rejoinWaitDays} days.`
            : $t`${member.name} keeps their account and backups, but you stop paying for their storage. They cannot join a family again for ${data.rejoinWaitDays} days.`,
          confirmText: $t`Remove`,
        },
        () => removeFamilyMember(member.userId),
        $t`Unable to remove this member.`,
      ),
  });

  const revokeAction = (pending: FamilyInviteDto): ActionItem => ({
    title: $t`Revoke invite`,
    icon: mdiEmailRemoveOutline,
    color: "danger",
    onAction: () =>
      confirmThen(
        {
          title: $t`Revoke invite`,
          prompt: $t`The invite link sent to ${pending.email} will stop working.`,
          confirmText: $t`Revoke`,
        },
        () => revokeFamilyInvite(pending.id),
        $t`Unable to revoke this invite.`,
      ),
  });

  const leave = () =>
    confirmThen(
      {
        title: $t`Leave family`,
        prompt: data.required
          ? $t`You keep your account and backups, and start paying for your own storage. We pause your backups and restores until you subscribe. You cannot join a family again for ${data.rejoinWaitDays} days.`
          : $t`You keep your account and backups, and start paying for your own storage. You cannot join a family again for ${data.rejoinWaitDays} days.`,
        confirmText: $t`Leave`,
      },
      () => leaveFamily(),
      $t`Unable to leave the family.`,
    );
</script>

<svelte:head><title>{$t`Family`} &middot; FUTO Backups</title></svelte:head>

<Stack gap={6}>
  <Stack gap={2}>
    <Heading tag="h1" size="medium">{$t`Family`}</Heading>

    {#if family.isOwner}
      <Text color="muted"
        >{$t`You pay for the storage of everyone in your family. You see how much each member stores, never what: their backups stay encrypted with their own keys.`}</Text
      >
    {:else}
      <Text color="muted"
        >{$t`${owner?.name ?? ""} pays for your storage. Your backups stay encrypted with your own key, and nobody else in the family can see them.`}</Text
      >
    {/if}
  </Stack>

  <StackList>
    {#snippet title()}
      {$t`Members`}
    {/snippet}

    {#each family.members as member (member.userId)}
      <StackListItem title={member.name} actions={[removeAction(member)]}>
        {#snippet icon()}
          <Icon icon={mdiAccount} />
        {/snippet}

        {member.email}
        {#if member.billableBytes !== null}
          &middot; <FormatBytes bytes={member.billableBytes} />
          {$t`billed`}
        {/if}

        {#snippet trailing()}
          {#if member.isOwner}
            <Badge size="small" color="primary">{$t`Owner`}</Badge>
          {/if}
        {/snippet}
      </StackListItem>
    {/each}
  </StackList>

  {#if family.totalBillableBytes !== null && family.members.length > 1}
    <Text
      >{$t`Total billed storage`}: <FormatBytes
        bytes={family.totalBillableBytes}
      /></Text
    >
  {/if}

  {#if family.invites.length > 0}
    <StackList>
      {#snippet title()}
        {$t`Pending invites`}
      {/snippet}

      {#each family.invites as pending (pending.id)}
        <StackListItem title={pending.email} actions={[revokeAction(pending)]}>
          {#snippet icon()}
            <Icon icon={mdiEmailOutline} />
          {/snippet}

          {$t`Expires ${new Date(pending.expiresAt).toLocaleDateString()}`}
        </StackListItem>
      {/each}
    </StackList>
  {/if}

  {#if family.canInvite}
    <form onsubmit={invite}>
      <Stack gap={2}>
        <Heading tag="h2" size="tiny">{$t`Invite someone`}</Heading>
        <Text size="small" color="muted"
          >{$t`They get a link to join your family, and can create a FUTO account if they don't have one.`}</Text
        >
        <HStack class="items-end">
          <Field label={$t`Email`} class="min-w-0 grow">
            <Input
              type="email"
              bind:value={email}
              placeholder="name@example.com"
            />
          </Field>
          <Button
            type="submit"
            class="shrink-0"
            disabled={busy || !email.trim()}>{$t`Send invite`}</Button
          >
        </HStack>
      </Stack>
    </form>

    {#if pendingShare}
      <Alert color={pendingShare.emailSent ? "success" : "info"}>
        <Stack gap={2}>
          <span>
            {#if pendingShare.emailSent}
              {$t`Invite emailed to ${pendingShare.email}. You can also share this link with them:`}
            {:else}
              {$t`Share this link with ${pendingShare.email} to invite them:`}
            {/if}
          </span>
          <HStack>
            <code class="min-w-0 grow truncate text-sm">{pendingShare.url}</code
            >
            <IconButton
              icon={mdiContentCopy}
              aria-label={$t`Copy invite link`}
              variant="ghost"
              color="secondary"
              shape="round"
              onclick={() => copy(pendingShare.url)}
            />
          </HStack>
        </Stack>
      </Alert>
    {/if}
  {/if}

  {#if !family.isOwner}
    <HStack>
      <Button color="danger" variant="outline" onclick={leave}
        >{$t`Leave family`}</Button
      >
    </HStack>
  {/if}
</Stack>
