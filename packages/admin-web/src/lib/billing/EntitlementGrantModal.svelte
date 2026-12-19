<script lang="ts">
  import { addBillingDomainEntitlement, addUserBillingEntitlement } from '$lib/api/fetch-client';
  import { handleError } from '$lib/utils/handle-error';
  import { Field, FormModal, HelperText, Input, Switch, Textarea } from '@immich/ui';
  import { mdiGiftOutline } from '@mdi/js';

  type Props = {
    userId?: string;
    onClose: (granted?: boolean) => void;
  };

  const { userId, onClose }: Props = $props();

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
    !!userId &&
      !unlimited &&
      (!/^\d+$/.test(amount) || freeGigabytes < 1 || !Number.isSafeInteger(freeGigabytes * 1_000_000_000)),
  );
  const normalizedDomain = $derived(domain.trim().toLowerCase().replace(/^@/, ''));
  const endsAt = $derived(until ? new Date(`${until}T00:00:00.000Z`) : undefined);
  const untilInvalid = $derived(
    !forever && (!endsAt || Number.isNaN(endsAt.getTime()) || endsAt.getTime() <= Date.now()),
  );
  const domainInvalid = $derived(!userId && !/^[^\s@]+\.[^\s@]+$/.test(normalizedDomain));

  const onSubmit = async () => {
    if (amountInvalid) {
      return;
    }

    const grant = {
      requiresSubscription: billingMode !== 'free',
      keepMinimum: billingMode === 'base',
      endsAt: forever ? null : endsAt!.toISOString(),
      reason,
    };
    try {
      await (userId
        ? addUserBillingEntitlement(userId, { ...grant, freeGigabytes: unlimited ? undefined : freeGigabytes })
        : addBillingDomainEntitlement({ ...grant, domain: normalizedDomain }));
      onClose(true);
    } catch (error) {
      handleError(error, 'Failed to grant free storage');
    }
  };
</script>

<FormModal
  title={userId ? 'Grant free storage' : 'Grant free storage to a domain'}
  icon={mdiGiftOutline}
  submitText="Grant"
  disabled={amountInvalid || untilInvalid || domainInvalid || !reason.trim()}
  {onClose}
  {onSubmit}
>
  <div class="flex flex-col gap-4">
    {#if userId}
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
    <Field label="Reason" required description="Only staff can see this.">
      <Textarea bind:value={reason} maxlength={500} />
    </Field>
  </div>
</FormModal>
