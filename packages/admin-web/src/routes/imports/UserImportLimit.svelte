<script lang="ts">
  import { getImportLimit, setImportLimit, type ImportLimitDto } from '$lib/api/fetch-client';
  import { Button, Field, Input, toastManager } from '@immich/ui';
  import { handleError } from '$lib/utils/handle-error';
  import { formatDateTime } from '$lib/utils/format';
  import { onMount } from 'svelte';
  import UserSection from '../users/[id]/UserSection.svelte';

  const { userId, inline = false, changed }: { userId: string; inline?: boolean; changed?: () => void } = $props();
  let current = $state<ImportLimitDto>();
  let editing = $state(false);
  let amount = $state('');
  let reason = $state('');
  let saving = $state(false);
  let failed = $state(false);
  async function load() {
    try {
      current = await getImportLimit(userId);
      failed = false;
    } catch (error) {
      failed = true;
      handleError(error, 'Unable to read the import limit');
    }
  }
  onMount(() => {
    void load();
  });
  function edit(value: number) {
    amount = String(value);
    reason = '';
    editing = true;
  }
  async function save() {
    if (!current || saving || !reason.trim()) return;
    saving = true;
    try {
      current = await setImportLimit(userId, { limitTB: Number(amount), reason: reason.trim() });
      editing = false;
      changed?.();
      toastManager.success('Import limit updated');
    } catch (error) {
      handleError(error, 'Could not update the import limit');
    } finally {
      saving = false;
    }
  }
</script>

<UserSection title="Restic import limit">
  {#snippet actions()}
    {#if !inline}<Button size="small" variant="outline" href={'/imports?userId=' + userId}>View imports</Button>{/if}
    {#if current && !editing}
      {@const policy = current}
      {#if current.limitTB !== current.defaultLimitTB}<Button
          size="small"
          variant="outline"
          onclick={() => edit(policy.defaultLimitTB)}>Reset to {policy.defaultLimitTB} TB</Button
        >{/if}
      <Button size="small" onclick={() => edit(policy.limitTB)}>Change limit</Button>
    {/if}
  {/snippet}
  {#if current}
    <p><strong>{current.limitTB} TB</strong> per import · {current.defaultLimitTB} TB default</p>
    {#if current.lastChange}<p class="mt-1 text-sm break-words text-muted">
        {current.lastChange.reason} · {current.lastChange.staffSub} · {formatDateTime(current.lastChange.at)}
      </p>{/if}
    {#if editing}
      <form
        class="mt-4 grid items-end gap-3 md:grid-cols-[10rem_1fr_auto]"
        onsubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Field label="Limit in TB" required><Input inputmode="numeric" bind:value={amount} /></Field>
        <Field label="Support ticket or reason" required
          ><Input maxlength={300} bind:value={reason} placeholder="Ticket reference" /></Field
        >
        <div class="flex gap-2">
          <Button variant="outline" disabled={saving} onclick={() => (editing = false)}>Cancel</Button>
          <Button
            type="submit"
            disabled={saving ||
              !reason.trim() ||
              !/^\d+$/.test(amount) ||
              Number(amount) < current.defaultLimitTB ||
              Number(amount) === current.limitTB}>Save limit</Button
          >
        </div>
      </form>
      <p class="mt-2 text-sm text-muted">
        Use whole decimal TB. This changes future imports for this payer only. Billing checks still apply.
      </p>
    {/if}
  {:else if failed}<Button variant="outline" onclick={load}>Retry</Button>
  {:else}<p>Loading limit…</p>{/if}
</UserSection>
