<script lang="ts">
  import { setSettings, type SettingsEntryDto } from '$lib/api/fetch-client';
  import { errorMessage } from '$lib/utils/handle-error';
  import { Field, FormModal, HelperText, Input, Textarea } from '@immich/ui';
  import { mdiCodeJson } from '@mdi/js';
  import { untrack } from 'svelte';
  import { parseValue, scopeError, settingKeys } from './settings';

  type Props = {
    entry?: SettingsEntryDto;
    onClose: (entry?: SettingsEntryDto) => void;
  };

  const { entry, onClose }: Props = $props();

  const isNew = $derived(!entry);

  let scope = $state(untrack(() => entry?.scope ?? ''));
  let raw = $state(untrack(() => JSON.stringify(entry?.value ?? {}, null, 2)));
  let serverError = $state<string | null>(null);

  const trimmedScope = $derived(scope.trim());
  const scopeProblem = $derived(trimmedScope ? scopeError(trimmedScope) : null);
  const parsed = $derived(parseValue(raw));

  const onSubmit = async () => {
    if (!parsed.value || scopeProblem) {
      return;
    }
    serverError = null;
    try {
      const { entry: saved } = await setSettings(trimmedScope, parsed.value);
      onClose(saved);
    } catch (error) {
      serverError = errorMessage(error, 'Failed to save the settings');
    }
  };
</script>

<FormModal
  title={isNew ? 'Add settings scope' : `Edit ${entry?.scope}`}
  icon={mdiCodeJson}
  submitText="Save"
  size="medium"
  disabled={!trimmedScope || !!scopeProblem || !parsed.value}
  {onClose}
  {onSubmit}
>
  <div class="flex flex-col gap-4">
    {#if isNew}
      <Field label="Scope" required invalid={!!scopeProblem}>
        <Input bind:value={scope} placeholder="global, site:<code> or cluster:<code>" class="font-mono" />
        {#if scopeProblem}
          <HelperText color="danger">{scopeProblem}</HelperText>
        {/if}
      </Field>
    {/if}
    <Field label="Value" invalid={parsed.errors.length > 0}>
      <Textarea bind:value={raw} rows={10} spellcheck={false} class="font-mono text-sm" />
      {#each parsed.errors as error (error)}
        <HelperText color="danger">{error}</HelperText>
      {/each}
    </Field>
    <ul class="flex flex-col gap-1 text-sm">
      {#each settingKeys as { key, description } (key)}
        <li><span class="font-mono">{key}</span> — {description}</li>
      {/each}
    </ul>
    {#if serverError}
      <HelperText color="danger">{serverError}</HelperText>
    {/if}
  </div>
</FormModal>
