<script lang="ts">
  import { createStorageOffer, type StorageOfferDto } from '$lib/api/fetch-client';
  import StorageBillingOptions, { type BillingMode } from '$lib/billing/StorageBillingOptions.svelte';
  import StorageEmailOptions from '$lib/billing/StorageEmailOptions.svelte';
  import { handleError } from '$lib/utils/handle-error';
  import type { StorageGrantTemplate } from '@common/server';
  import { Field, FormModal, HelperText, Input, Switch, Textarea } from '@immich/ui';
  import { mdiGiftOutline } from '@mdi/js';
  import { on } from 'svelte/events';
  import { discordIds } from './offer';

  const { onClose }: { onClose: (offer?: StorageOfferDto) => void } = $props();
  let saving = $state(false);
  let name = $state('');
  let amount = $state('');
  let billingMode = $state<BillingMode>('free');
  let forever = $state(true);
  let until = $state('');
  let roles = $state('');
  let users = $state('');
  let template = $state<StorageGrantTemplate | 'none'>('thank_you');

  const roleIds = $derived(discordIds(roles, 'role'));
  const discordUserIds = $derived(discordIds(users, 'user'));
  const freeGigabytes = $derived(Number(amount));
  const invalidAmount = $derived(
    !/^\d+$/.test(amount) || freeGigabytes < 1 || !Number.isSafeInteger(freeGigabytes * 1_000_000_000),
  );
  const endsAt = $derived(forever || !until ? null : new Date(`${until}T00:00:00.000Z`));
  const invalidDate = $derived(!forever && (!endsAt || !(endsAt.getTime() > Date.now())));
  const invalid = $derived(
    !name.trim() ||
      invalidAmount ||
      invalidDate ||
      !roleIds ||
      !discordUserIds ||
      !(roleIds.length || discordUserIds.length),
  );

  $effect(() => {
    if (saving) {
      return on(
        window,
        'keydown',
        (event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
          }
        },
        { capture: true },
      );
    }
  });

  const onSubmit = async () => {
    if (invalid || saving || !roleIds || !discordUserIds) return;
    saving = true;
    try {
      const offer = await createStorageOffer({
        name: name.trim(),
        roleIds,
        discordUserIds,
        freeGigabytes,
        requiresSubscription: billingMode !== 'free',
        keepMinimum: billingMode === 'base',
        endsAt: endsAt?.toISOString() ?? null,
        emailTemplate: template === 'none' ? null : template,
      });
      onClose(offer);
    } catch (error) {
      handleError(error, 'Failed to create the storage offer');
    } finally {
      saving = false;
    }
  };
</script>

<FormModal
  title="Create Discord offer"
  size="large"
  icon={mdiGiftOutline}
  submitText="Create offer"
  disabled={invalid}
  {onSubmit}
  onClose={() => {
    if (!saving) onClose();
  }}
>
  <div class="grid gap-6 md:grid-cols-2">
    <div class="flex min-w-0 flex-col gap-4">
      <Field label="Offer name" required description="Only staff can see this name.">
        <Input bind:value={name} maxlength={100} placeholder="Community supporters" />
      </Field>
      <Field
        label={billingMode === 'base' ? 'Extra storage (GB)' : 'Free storage (GB)'}
        required
        invalid={!!amount && invalidAmount}
      >
        <Input bind:value={amount} inputmode="numeric" placeholder="250" />
        {#if amount && invalidAmount}<HelperText color="danger">Enter a whole number from 1 to 9,007,199.</HelperText
          >{/if}
      </Field>
      <StorageBillingOptions bind:billingMode />
      <Field label="Never expires"><Switch bind:checked={forever} /></Field>
      {#if !forever}
        <Field
          label="Expires (UTC)"
          required
          invalid={!!until && invalidDate}
          description="Claims and allowances end at midnight on this date."
        >
          <Input type="date" bind:value={until} />
          {#if until && invalidDate}<HelperText color="danger">Choose a future date.</HelperText>{/if}
        </Field>
      {/if}
    </div>
    <div class="flex min-w-0 flex-col gap-4">
      <div class="space-y-1">
        <h2 class="font-semibold">Who can claim</h2>
        <p class="text-sm text-slate-600 dark:text-slate-300">
          Add at least one role or person. Anyone with a listed role or user ID can claim once. Losing the role later
          won’t remove storage.
        </p>
      </div>
      <Field label="Discord role IDs" invalid={!roleIds}>
        <Textarea bind:value={roles} rows={2} placeholder="Paste role IDs, separated by commas" />
        {#if !roleIds}<HelperText color="danger">Enter up to 250 Discord role IDs.</HelperText>{/if}
      </Field>
      <Field label="Discord user IDs" invalid={!discordUserIds}>
        <Textarea bind:value={users} rows={2} placeholder="Paste individual user IDs" />
        {#if !discordUserIds}<HelperText color="danger">Enter up to 1,000 Discord user IDs.</HelperText>{/if}
      </Field>
      <StorageEmailOptions bind:template />
      <p class="text-sm text-slate-600 dark:text-slate-300">
        {template === 'none' ? 'No email will be sent.' : 'The email is sent after a successful claim.'}
        Creating an offer won’t post it to Discord.
      </p>
    </div>
  </div>
</FormModal>
