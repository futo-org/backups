<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { useTicket, useTicketAction } from "$lib/services/ticket.service";
  import { RelativeTime, Suspense } from "@futo-org/backups-orchestrator-ui";
  import FormatBytes from "$lib/components/FormatBytes.svelte";
  import {
    Button,
    Modal,
    ModalBody,
    ModalFooter,
    ModalHeader,
    Stack,
    VStack,
  } from "@immich/ui";

  const ticketId = $derived(page.params.ticketId);

  // svelte-ignore state_referenced_locally
  const query = useTicket(ticketId!);
  const action = useTicketAction();

  const ACTION_STRINGS = {
    "repository.delete": "You're about to irreversibly delete this repository.",
    "repository.disable-worm": "You are about to make the repository writable.",
    "connection.delete":
      "You're about to irreversibly delete this connection and every backup it holds. Devices signed in to it are signed out.",
  };

  const ACTION_CONFIRM_STRINGS = {
    "repository.delete": "Permanently Delete",
    "repository.disable-worm": "Disable Write-only",
    "connection.delete": "Permanently Delete",
  };

  const leave = async () => {
    if (query.data?.action === "connection.delete") {
      await goto("/dashboard/connections");
      return;
    }
    window.close();
  };

  const onConfirm = async () => {
    await action.mutateAsync(query.data!);
    await leave();
  };

  // TODO: complete UI once design is ready
</script>

<svelte:head><title>Confirm Action &middot; FUTO Backups</title></svelte:head>

<Modal title="Confirm Action">
  <ModalBody>
    <Suspense {query}>
      {#snippet children(ticket)}
        <Stack>
          <h1>{ACTION_STRINGS[ticket.action]}</h1>

          {#if ticket.connection}
            <VStack gap={0}>
              <strong>{ticket.connection.name}</strong>
              <span>Backups: {ticket.connection.repositoryCount}</span>
              <span
                >Size: <FormatBytes bytes={ticket.connection.sizeBytes} /></span
              >
            </VStack>
          {:else if ticket.metrics}
            <VStack gap={0}>
              <strong>{ticket.repositoryName}</strong>
              <span
                >Size: <FormatBytes
                  bytes={ticket.meter?.sizeBytes ?? ticket.metrics.sizeBytes}
                /></span
              >
              {#if ticket.metrics.lastBackup}
                <i
                  >Last backed up <RelativeTime
                    time={ticket.metrics.lastBackup}
                  /></i
                >
              {:else}
                <i>Never successfully backed up</i>
              {/if}
            </VStack>
          {/if}
        </Stack>
      {/snippet}
    </Suspense>
  </ModalBody>
  <ModalFooter>
    <div class="grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
      <Button
        color="secondary"
        shape="round"
        onclick={leave}
        disabled={action.isPending}>Cancel</Button
      >
      <Button
        color="danger"
        shape="round"
        disabled={!query.isSuccess || action.isPending}
        onclick={onConfirm}
        >{ACTION_CONFIRM_STRINGS[query.data?.action!] ?? "Confirm"}</Button
      >
    </div>
  </ModalFooter>
</Modal>
