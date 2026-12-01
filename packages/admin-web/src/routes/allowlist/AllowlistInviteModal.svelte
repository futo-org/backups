<script lang="ts">
  import {
    inviteBatch,
    inviteEmails,
    type AllowlistEntryDto,
  } from "$lib/api/fetch-client";
  import { handleError } from "$lib/utils/handle-error";
  import { Field, FormModal, NumberInput, Textarea } from "@immich/ui";
  import { mdiEmailFastOutline } from "@mdi/js";

  type Props = {
    mode: "emails" | "batch";
    onClose: (entries?: AllowlistEntryDto[]) => void;
  };

  const { mode, onClose }: Props = $props();

  let raw = $state("");
  let count = $state(10);

  const emails = $derived(
    raw
      .split(/[\s,;]+/)
      .map((email) => email.trim())
      .filter(Boolean),
  );

  const onSubmit = async () => {
    try {
      const { items } =
        mode === "emails"
          ? await inviteEmails({ emails: emails as [string, ...string[]] })
          : await inviteBatch({ count });
      onClose(items);
    } catch (error) {
      handleError(error, "Failed to send invites");
    }
  };
</script>

<FormModal
  title={mode === "emails" ? "Invite by email" : "Invite oldest staged"}
  icon={mdiEmailFastOutline}
  submitText="Send invites"
  disabled={mode === "emails" ? emails.length === 0 : count < 1}
  {onClose}
  {onSubmit}
>
  {#if mode === "emails"}
    <Field
      label="Emails"
      description="One per line, or separated by commas. New addresses are added; existing entries are marked invited. Only entries that never got an invite email are emailed."
    >
      <Textarea
        bind:value={raw}
        rows={8}
        placeholder="alice@example.com&#10;bob@example.com"
      />
    </Field>
    <p class="mt-2 text-sm">
      {emails.length} address{emails.length === 1 ? "" : "es"}
    </p>
  {:else}
    <Field
      label="How many"
      description="Invites the oldest staged entries and emails each their code (max 500)."
    >
      <NumberInput bind:value={count} min={1} max={500} />
    </Field>
  {/if}
</FormModal>
