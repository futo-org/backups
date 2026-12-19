<script lang="ts">
  import {
    addBillingDomainEntitlement,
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
    onClose: (result?: 'silent' | NonNullable<UserBillingEntitlementCreatedDto['emailStatus']>) => void;
  };

  const { user, familyMember = false, onClose }: Props = $props();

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
  const billingOptions = [
    { value: 'free', label: 'No subscription required', detail: 'No card needed within the allowance.' },
    {
      value: 'waived',
      label: 'Free with a subscription',
      detail: 'Pay nothing within the allowance.',
    },
    {
      value: 'base',
      label: 'Subscription at the base price',
      detail: 'Adds storage to the plan’s included amount.',
    },
  ] as const;
  let billingMode = $state<(typeof billingOptions)[number]['value']>('free');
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

  const emailOptions = [
    { value: 'generic', label: 'Generic' },
    { value: 'thank_you', label: 'Thank you' },
    { value: 'none', label: 'No email' },
  ] as const;
  let template = $state<StorageGrantTemplate | 'none'>('generic');
  const emailTemplate = $derived(user && !user.disabled && template !== 'none' ? template : undefined);
  const terms = $derived({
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
        const created = await addUserBillingEntitlement(user.id, {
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
      handleError(error, 'Failed to grant free storage');
    } finally {
      saving = false;
    }
  };
</script>

<FormModal
  title={user ? 'Grant free storage' : 'Grant free storage to a domain'}
  icon={mdiGiftOutline}
  size={user ? 'large' : 'small'}
  submitText={emailTemplate ? 'Grant and email' : 'Grant storage'}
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
        <Field label="Unlimited storage">
          <Switch bind:checked={unlimited} />
        </Field>
        {#if !unlimited}
          <Field
            label={billingMode === 'base' ? 'Extra storage (GB)' : 'Free storage (GB)'}
            required
            invalid={amount !== '' && amountInvalid}
          >
            <Input bind:value={amount} inputmode="numeric" placeholder="100" />
            {#if amount !== '' && amountInvalid}
              <HelperText color="danger">Enter a whole number from 1 to 9,007,199.</HelperText>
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
      <fieldset>
        <legend class="mb-2 text-sm font-medium">Billing</legend>
        <div class="divide-y overflow-hidden rounded-lg border">
          {#each billingOptions as option (option.value)}
            <label class="flex cursor-pointer items-start gap-3 px-3 py-2.5 has-checked:bg-primary-50">
              <input
                type="radio"
                name="billingMode"
                value={option.value}
                bind:group={billingMode}
                class="mt-1 size-4 shrink-0 accent-primary"
              />
              <span class="flex flex-col gap-0.5 text-sm">
                <span class="font-medium">{option.label}</span>
                <span class="text-slate-600 dark:text-slate-300">{option.detail}</span>
              </span>
            </label>
          {/each}
        </div>
      </fieldset>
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
          <fieldset class="min-w-0">
            <legend class="mb-2 text-sm font-medium">Email notification</legend>
            <div class="grid grid-cols-3 rounded-lg border bg-slate-50 p-1 dark:bg-slate-900">
              {#each emailOptions as option (option.value)}
                <label
                  class="cursor-pointer rounded-md py-1.5 text-center text-sm font-medium has-checked:bg-primary has-checked:text-white has-focus-visible:ring-2 has-focus-visible:ring-primary"
                >
                  <input type="radio" class="sr-only" name="template" value={option.value} bind:group={template} />
                  {option.label}
                </label>
              {/each}
            </div>
          </fieldset>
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
