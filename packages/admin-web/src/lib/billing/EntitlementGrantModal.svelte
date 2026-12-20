<script lang="ts">
  import StorageEmailOptions from './StorageEmailOptions.svelte';
  import StorageBillingOptions, { type BillingMode } from './StorageBillingOptions.svelte';
  import {
    addBillingDomainEntitlement,
    issueStorageCredits,
    addUserBillingEntitlement,
    type UserBillingEntitlementCreatedDto,
    type UserDto,
  } from '$lib/api/fetch-client';
  import { handleError } from '$lib/utils/handle-error';
  import { storageGrantMessage, type StorageGrantTemplate } from '@common/server';
  import { Field, FormModal, HelperText, Input, Switch, Textarea } from '@immich/ui';
  import { mdiGiftOutline } from '@mdi/js';
  import { on } from 'svelte/events';

  type Props = {
    user?: UserDto;
    familyMember?: boolean;
    creditBalance?: number;
    onClose: (result?: 'silent' | NonNullable<UserBillingEntitlementCreatedDto['emailStatus']>) => void;
  };

  const { user, familyMember = false, creditBalance, onClose }: Props = $props();

  const credit = $derived(creditBalance !== undefined);
  const requestId = crypto.randomUUID();
  let saving = $state(false);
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
  let domain = $state('');
  let billingMode = $state<BillingMode>('free');
  let unlimited = $state(false);
  let amount = $state('');
  let forever = $state(true);
  let until = $state('');
  let reason = $state('');

  const freeGigabytes = $derived(Number(amount));
  const amountInvalid = $derived(
    !!user &&
      !unlimited &&
      (!/^\d+$/.test(amount) || freeGigabytes < 1 || !Number.isSafeInteger(freeGigabytes * 1_000_000_000)),
  );
  const normalizedDomain = $derived(domain.trim().toLowerCase().replace(/^@/, ''));
  const endsAt = $derived(until ? new Date(`${until}T00:00:00.000Z`) : undefined);
  const untilInvalid = $derived(
    !forever && (!endsAt || Number.isNaN(endsAt.getTime()) || endsAt.getTime() <= Date.now()),
  );
  const domainInvalid = $derived(!user && !/^[^\s@]+\.[^\s@]+$/.test(normalizedDomain));

  let template = $state<StorageGrantTemplate | 'none'>('generic');
  const emailTemplate = $derived(user && !user.disabled && template !== 'none' ? template : undefined);
  const terms = $derived({
    isCredit: credit,
    freeGigabytes: unlimited ? null : freeGigabytes,
    requiresSubscription: billingMode !== 'free',
    keepMinimum: billingMode === 'base',
    endsAt: forever || untilInvalid ? null : endsAt!,
  });
  const preview = $derived(emailTemplate ? storageGrantMessage(emailTemplate, terms, familyMember) : undefined);
  const invalid = $derived(amountInvalid || untilInvalid || domainInvalid || !reason.trim());

  const onSubmit = async () => {
    if (invalid || saving) {
      return;
    }

    const grant = {
      requiresSubscription: terms.requiresSubscription,
      keepMinimum: terms.keepMinimum,
      endsAt: terms.endsAt?.toISOString() ?? null,
      reason,
    };
    saving = true;
    try {
      if (user) {
        const created = credit
          ? await issueStorageCredits(user.id, {
              requestId,
              endsAt: grant.endsAt,
              reason,
              gigabyteMonths: freeGigabytes,
              emailTemplate,
            })
          : await addUserBillingEntitlement(user.id, {
              ...grant,
              freeGigabytes: terms.freeGigabytes ?? undefined,
              emailTemplate,
            });
        onClose(created.emailStatus ?? 'silent');
      } else {
        await addBillingDomainEntitlement({ ...grant, domain: normalizedDomain });
        onClose('silent');
      }
    } catch (error) {
      handleError(
        error,
        credit
          ? 'Could not confirm this top-up. Retry here to avoid issuing it twice.'
          : 'Failed to grant free storage',
      );
    } finally {
      saving = false;
    }
  };
</script>

<FormModal
  title={credit ? 'Issue storage credits' : user ? 'Grant free storage' : 'Grant free storage to a domain'}
  icon={mdiGiftOutline}
  size={user ? 'large' : 'small'}
  submitText={credit ? 'Issue credits' : emailTemplate ? 'Grant and email' : 'Grant storage'}
  disabled={invalid}
  onClose={() => {
    if (!saving) {
      onClose();
    }
  }}
  {onSubmit}
>
  <div class={user ? 'grid gap-5 md:grid-cols-2 md:gap-6' : 'space-y-4'}>
    <div class="flex min-w-0 flex-col gap-4">
      {#if user}
        {#if !credit}<Field label="Unlimited storage">
            <Switch bind:checked={unlimited} />
          </Field>{/if}
        {#if !unlimited}
          <Field
            label={credit
              ? 'One-time credit (GB-months)'
              : billingMode === 'base'
                ? 'Extra storage (GB)'
                : 'Free storage (GB)'}
            required
            invalid={amount !== '' && amountInvalid}
          >
            <Input bind:value={amount} inputmode="numeric" placeholder={credit ? '12000' : '100'} />
            {#if amount !== '' && amountInvalid}
              <HelperText color="danger">Enter a whole number from 1 to 9,007,199.</HelperText>
            {:else if credit}
              <HelperText
                >12,000 GB-months covers a year at 1 TB. Each month with storage uses at least 500 GB-months.</HelperText
              >
            {:else}
              <HelperText>The largest eligible allowance applies.</HelperText>
            {/if}
          </Field>
        {/if}
      {:else}
        <Field
          label="Domain"
          description="Includes future signups on this domain."
          required
          invalid={domain !== '' && domainInvalid}
        >
          <Input bind:value={domain} placeholder="example.org" />
        </Field>
      {/if}
      {#if creditBalance !== undefined}
        <div class="space-y-1 rounded-lg border p-3 text-sm">
          <p class="font-medium break-all">{user?.email}</p>
          <p>{(creditBalance / 1000).toLocaleString()} GB-months available</p>
          {#if !amountInvalid}
            <p class="font-semibold text-primary">
              {(creditBalance / 1000 + freeGigabytes).toLocaleString()} GB-months after issue
            </p>
            {#if creditBalance / 1000 + freeGigabytes < 500}<p>
                More credits or a subscription will be needed to start a month.
              </p>{/if}
          {/if}
          {#if familyMember}<p>On hold while this user is a family member. The expiry still applies.</p>{/if}
        </div>
      {:else}<StorageBillingOptions bind:billingMode />{/if}
      <Field label="Never expires">
        <Switch bind:checked={forever} />
      </Field>
      {#if !forever}
        <Field label="Expires (UTC)" required invalid={until !== '' && untilInvalid}>
          <Input type="date" bind:value={until} />
        </Field>
      {/if}
    </div>
    <div class="flex min-w-0 flex-col gap-4">
      {#if user}
        {#if user.disabled}
          <p class="text-sm text-slate-600 dark:text-slate-300">This account is disabled. No email will be sent.</p>
        {:else}
          <StorageEmailOptions bind:template />
          {#if preview}
            <div class="rounded-lg border text-sm">
              <div class="space-y-1 border-b px-4 py-3">
                <p class="break-all text-slate-600 dark:text-slate-300">To {user.email}</p>
                <p class="font-semibold">{preview.subject}</p>
              </div>
              <div class="space-y-3 px-4 py-3">
                <p>{preview.intro}</p>
                {#if preview.familyNotice}
                  <p>{preview.familyNotice}</p>
                {/if}
                {#if amountInvalid || untilInvalid}
                  <p class="text-sm text-slate-600 dark:text-slate-300">
                    {amountInvalid ? 'Enter a storage amount' : 'Choose a future date'} to complete the preview.
                  </p>
                {:else}
                  <div class="space-y-1">
                    <p class="font-semibold">{preview.allowance}</p>
                    <p>{preview.terms}</p>
                    <p>{preview.expires}</p>
                  </div>
                  <p class="text-slate-600 dark:text-slate-300">{preview.note}</p>
                {/if}
              </div>
            </div>
          {:else}
            <p class="text-sm text-slate-600 dark:text-slate-300">
              The storage will be granted without emailing the user.
            </p>
          {/if}
        {/if}
      {/if}
      <Field label="Reason" required description="Only staff can see this.">
        <Textarea bind:value={reason} maxlength={500} />
      </Field>
    </div>
  </div>
</FormModal>
