<script module lang="ts">
  export type BillingMode = 'free' | 'waived' | 'base';
</script>

<script lang="ts">
  let { billingMode = $bindable() }: { billingMode: BillingMode } = $props();
  const billingOptions = [
    {
      value: 'free',
      label: 'No subscription required',
      detail: 'No card needed. Without a subscription, backups and restores stop above the limit.',
    },
    {
      value: 'waived',
      label: 'Free with a subscription',
      detail: 'The base price is waived when the allowance covers all usage for the full billing period.',
    },
    {
      value: 'base',
      label: 'Subscription at the base price',
      detail: 'Adds storage to the plan’s included amount.',
    },
  ] as const;
</script>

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
