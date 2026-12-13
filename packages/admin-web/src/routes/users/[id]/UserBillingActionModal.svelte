<script lang="ts">
  import {
    cancelUserBilling,
    createUserBillingProviderUrl,
    reactivateUserBilling,
    resendUserBillingStatement,
    resyncUserBilling,
    type UserBillingResponseDto,
  } from '$lib/api/fetch-client';
  import { formatMoney, formatUtcDate } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import { Field, FormModal, modalManager, Select, Textarea } from '@immich/ui';
  import { mdiCreditCardOutline } from '@mdi/js';

  type Action = 'open_provider' | 'resync' | 'reactivate' | 'cancel_at_period_end' | 'cancel_now' | 'resend_statement';
  type Props = {
    userId: string;
    billing: NonNullable<UserBillingResponseDto['billing']>;
    onClose: (isDone?: boolean) => void;
  };

  const { userId, billing, onClose }: Props = $props();

  let action = $state<Action>('open_provider');
  let invoiceId = $state<string>();
  let reason = $state('');

  const subscription = $derived(billing.subscription);
  const finalStatements = $derived(billing.statements.filter((statement) => statement.status !== 'draft'));

  const actions = $derived(
    [
      { value: 'open_provider' as const, label: 'Open in Stripe', isAvailable: true },
      { value: 'resync' as const, label: 'Re-sync from Stripe', isAvailable: !!subscription },
      {
        value: 'reactivate' as const,
        label: 'Undo scheduled cancellation',
        isAvailable: !!subscription && !subscription.endedAt && !!subscription.cancelAt,
      },
      {
        value: 'cancel_at_period_end' as const,
        label: 'Cancel at period end',
        isAvailable: !!subscription && !subscription.endedAt && !subscription.cancelAt,
      },
      {
        value: 'cancel_now' as const,
        label: 'End subscription now',
        isAvailable: !!subscription && !subscription.endedAt,
      },
      { value: 'resend_statement' as const, label: 'Resend statement', isAvailable: finalStatements.length > 0 },
    ]
      .filter((option) => option.isAvailable)
      .map(({ value, label }) => ({ value, label })),
  );

  const statements = $derived(
    finalStatements.map((statement) => ({
      value: statement.providerInvoiceId,
      label: `${formatUtcDate(statement.periodEnd)} · ${formatMoney(statement.total, statement.currency)}`,
    })),
  );

  const onSubmit = async () => {
    if (action === 'cancel_now') {
      const confirmed = await modalManager.showDialog({
        title: 'End the subscription now?',
        prompt: 'The customer’s subscription ends when you confirm.',
        confirmText: 'End subscription now',
        confirmColor: 'danger',
      });

      if (!confirmed) {
        return;
      }
    }

    try {
      switch (action) {
        case 'open_provider': {
          const { url } = await createUserBillingProviderUrl(userId, { reason });
          location.assign(url);
          return;
        }
        case 'resync': {
          await resyncUserBilling(userId, { reason });
          break;
        }
        case 'reactivate': {
          await reactivateUserBilling(userId, { reason });
          break;
        }
        case 'cancel_at_period_end':
        case 'cancel_now': {
          await cancelUserBilling(userId, { reason, immediately: action === 'cancel_now' });
          break;
        }
        case 'resend_statement': {
          await resendUserBillingStatement(userId, invoiceId ?? '', { reason });
          break;
        }
      }

      onClose(true);
    } catch (error) {
      handleError(error, 'Failed to complete the billing operation');
    }
  };
</script>

<FormModal
  title="Billing operation"
  icon={mdiCreditCardOutline}
  submitText="Apply operation"
  disabled={!reason.trim() || (action === 'resend_statement' && !invoiceId)}
  {onClose}
  {onSubmit}
>
  <div class="flex flex-col gap-4">
    <Field label="Operation">
      <Select options={actions} bind:value={action} />
    </Field>
    {#if action === 'resend_statement'}
      <Field label="Statement" required>
        <Select options={statements} bind:value={invoiceId} placeholder="Choose a statement" />
      </Field>
    {/if}
    <Field label="Reason" required>
      <Textarea bind:value={reason} maxlength={500} />
    </Field>
  </div>
</FormModal>
