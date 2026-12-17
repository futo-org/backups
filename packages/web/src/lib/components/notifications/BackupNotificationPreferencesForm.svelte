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

  const graceOptions = $derived([
    { value: "1", label: $t`1 hour` },
    { value: "6", label: $t`6 hours` },
    { value: "12", label: $t`12 hours` },
    { value: "24", label: $t`1 day` },
    { value: "48", label: $t`2 days` },
    { value: "72", label: $t`3 days` },
    { value: "168", label: $t`1 week` },
    { value: "336", label: $t`2 weeks` },
  ]);

  const frequencyHint = $derived(
    preferences.frequency === "change"
      ? $t`Skips repeats, like a second failure in a row.`
      : $t`One email per matching backup.`,
  );
</script>

<Stack gap={4}>
  <Field
    label={$t`Missed backups`}
    description={$t`No backup succeeded by the time the app's schedule expected one.`}
    {disabled}
  >
    <Switch
      checked={preferences.onOverdue}
      onCheckedChange={(onOverdue) => update({ onOverdue })}
    />
  </Field>
  <div
    class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
  >
    <div class="min-w-0 flex-1">
      <Label label={$t`Wait after a scheduled run`} size="small" />
      <Text color="muted" size="small"
        >{$t`How long a backup can be late before it counts as missed.`}</Text
      >
    </div>
    <Field
      disabled={disabled || !preferences.onOverdue}
      class="sm:w-60 sm:shrink-0"
    >
      <Select
        options={graceOptions}
        value={String(preferences.overdueGraceHours)}
        placeholder={$t`Wait after a scheduled run`}
        onChange={(hours: string) =>
          update({ overdueGraceHours: Number(hours) })}
      />
    </Field>
  </div>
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
