<script lang="ts">
  import type {
    BackupNotificationFrequency,
    BackupNotificationPreferencesDto,
  } from "@futo-org/backups-api-client";
  import { Field, Label, Select, Stack, Switch, Text } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    preferences: BackupNotificationPreferencesDto;
    disabled?: boolean;
    onChange: (preferences: BackupNotificationPreferencesDto) => void;
  };

  const { preferences, disabled = false, onChange }: Props = $props();

  const update = (changes: Partial<BackupNotificationPreferencesDto>) =>
    onChange({ ...preferences, ...changes });

  const frequencyOptions = $derived([
    { value: "change" as const, label: $t`When the result changes` },
    { value: "every" as const, label: $t`After every backup` },
  ]);

  const frequencyHint = $derived(
    preferences.frequency === "change"
      ? $t`Skips repeats, like a second failure in a row.`
      : $t`One email per matching backup.`,
  );
</script>

<Stack gap={4}>
  <Field
    label={$t`Failed backups`}
    description={$t`Nothing new was saved.`}
    {disabled}
  >
    <Switch
      checked={preferences.onFailure}
      onCheckedChange={(onFailure) => update({ onFailure })}
    />
  </Field>
  <Field
    label={$t`Backups with warnings`}
    description={$t`Finished, but reported problems such as skipped files.`}
    {disabled}
  >
    <Switch
      checked={preferences.onWarning}
      onCheckedChange={(onWarning) => update({ onWarning })}
    />
  </Field>
  <Field
    label={$t`Successful backups`}
    description={$t`Finished without problems.`}
    {disabled}
  >
    <Switch
      checked={preferences.onSuccess}
      onCheckedChange={(onSuccess) => update({ onSuccess })}
    />
  </Field>
  <div
    class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
  >
    <div class="min-w-0 flex-1">
      <Label label={$t`When to email`} size="small" />
      <Text color="muted" size="small">{frequencyHint}</Text>
    </div>
    <Field {disabled} class="sm:w-60 sm:shrink-0">
      <Select
        options={frequencyOptions}
        value={preferences.frequency}
        placeholder={$t`When to email`}
        onChange={(frequency: BackupNotificationFrequency) =>
          update({ frequency })}
      />
    </Field>
  </div>
</Stack>
