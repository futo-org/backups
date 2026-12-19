<script lang="ts">
  import type { StorageGrantTemplate } from '@common/server';
  let { template = $bindable() }: { template: StorageGrantTemplate | 'none' } = $props();
  const emailOptions = [
    { value: 'generic', label: 'Generic' },
    { value: 'thank_you', label: 'Thank you' },
    { value: 'none', label: 'No email' },
  ] as const;
</script>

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
