<script lang="ts">
  import {
    listAllowlist,
    removeAllowlistEntry,
    type AllowlistEntryDto,
  } from "$lib/api/fetch-client";
  import BooleanBadge from "$lib/components/BooleanBadge.svelte";
  import CopyButton from "$lib/components/CopyButton.svelte";
  import EmptyState from "$lib/components/EmptyState.svelte";
  import LoadMore from "$lib/components/LoadMore.svelte";
  import PageHeader from "$lib/components/PageHeader.svelte";
  import { CursorList } from "$lib/utils/cursor-list.svelte";
  import { formatDateTime, formatRelative } from "$lib/utils/format";
  import { handleError } from "$lib/utils/handle-error";
  import {
    Button,
    IconButton,
    modalManager,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeading,
    TableRow,
    toastManager,
  } from "@immich/ui";
  import { mdiDeleteOutline, mdiEmailFastOutline, mdiPlus } from "@mdi/js";
  import { onMount } from "svelte";
  import AllowlistAddModal from "./AllowlistAddModal.svelte";
  import AllowlistInviteModal from "./AllowlistInviteModal.svelte";

  const list = new CursorList<AllowlistEntryDto>(
    (cursor) => listAllowlist({ cursor, limit: "100" }),
    "Failed to load the allowlist",
  );

  onMount(() => list.reload());

  const add = async () => {
    if (await modalManager.show(AllowlistAddModal)) {
      toastManager.success("Added to the allowlist");
      await list.reload();
    }
  };

  const invite = async (mode: "emails" | "batch") => {
    const entries = await modalManager.show(AllowlistInviteModal, { mode });
    if (entries) {
      const emailed = entries.filter((entry) => entry.inviteEmailSentAt).length;
      toastManager.success(`${entries.length} invited, ${emailed} emailed`);
      await list.reload();
    }
  };

  const remove = async (entry: AllowlistEntryDto) => {
    if (!entry.email) {
      return;
    }
    const confirmed = await modalManager.showDialog({
      title: "Remove from allowlist",
      prompt: `Remove ${entry.email}? Their invite code stops working.`,
      confirmText: "Remove",
      confirmColor: "danger",
    });
    if (!confirmed) {
      return;
    }
    try {
      await removeAllowlistEntry(entry.email);
      list.items = list.items.filter((item) => item.id !== entry.id);
      toastManager.success("Removed");
    } catch (error) {
      handleError(error, "Failed to remove the entry");
    }
  };
</script>

<PageHeader
  title="Allowlist"
  description="Who may sign up during the beta, and the invite codes they were sent."
>
  {#snippet actions()}
    <Button leadingIcon={mdiPlus} onclick={add}>Add</Button>
    <Button
      leadingIcon={mdiEmailFastOutline}
      variant="outline"
      onclick={() => invite("emails")}>Invite emails</Button
    >
    <Button variant="outline" color="secondary" onclick={() => invite("batch")}
      >Invite staged batch</Button
    >
  {/snippet}
</PageHeader>

{#if list.items.length === 0}
  <EmptyState loading={!list.loaded} message="The allowlist is empty." />
{:else}
  <div class="overflow-x-auto">
    <Table striped spacing="small">
      <TableHeader>
        <TableHeading>Email</TableHeading>
        <TableHeading>Invite code</TableHeading>
        <TableHeading>Invited</TableHeading>
        <TableHeading>Emailed</TableHeading>
        <TableHeading>Used</TableHeading>
        <TableHeading>Created</TableHeading>
        <TableHeading class="w-12"
          ><span class="sr-only">Actions</span></TableHeading
        >
      </TableHeader>
      <TableBody>
        {#each list.items as entry (entry.id)}
          <TableRow>
            <TableCell class="break-all">{entry.email ?? "—"}</TableCell>
            <TableCell>
              <span class="font-mono">{entry.inviteCode}</span>
              <CopyButton value={entry.inviteCode} label="Copy invite code" />
            </TableCell>
            <TableCell
              ><BooleanBadge
                value={entry.invited}
                yes="Invited"
                no="Staged"
              /></TableCell
            >
            <TableCell title={formatDateTime(entry.inviteEmailSentAt)}
              >{formatRelative(entry.inviteEmailSentAt)}</TableCell
            >
            <TableCell title={formatDateTime(entry.inviteUsedAt)}>
              <BooleanBadge value={entry.inviteUsed} yes="Signed up" no="No" />
            </TableCell>
            <TableCell title={formatDateTime(entry.createdAt)}
              >{formatRelative(entry.createdAt)}</TableCell
            >
            <TableCell>
              {#if entry.email}
                <IconButton
                  icon={mdiDeleteOutline}
                  aria-label="Remove {entry.email}"
                  variant="ghost"
                  color="danger"
                  size="small"
                  onclick={() => remove(entry)}
                />
              {/if}
            </TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  </div>
  <LoadMore
    hasMore={list.hasMore}
    loading={list.loading}
    onclick={() => list.more()}
  />
{/if}
