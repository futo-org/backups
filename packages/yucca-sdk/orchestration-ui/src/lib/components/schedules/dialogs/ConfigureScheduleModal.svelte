<script lang="ts">
  import { modalIcon } from "$lib/host";
  import type { ScheduleDto } from "$lib/fetch-client";
  import { useUpdateSchedule } from "$lib/services/schedule.service";
  import { isValidCron } from "$lib/utils/cron";
  import { Field, FormModal, Input, Stack, Switch } from "@immich/ui";
  import ScheduleEditor from "../ScheduleEditor.svelte";
  import RepositoryPicker from "../RepositoryPicker.svelte";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    onClose: () => void;
    schedule: ScheduleDto;
  };

  const { onClose, schedule }: Props = $props();

  // svelte-ignore state_referenced_locally
  let name = $state(schedule.name);
  // svelte-ignore state_referenced_locally
  let cron = $state(schedule.cron);
  // svelte-ignore state_referenced_locally
  let repositories = $state([...schedule.repositories]);
  // svelte-ignore state_referenced_locally
  let concurrent = $state(schedule.concurrent);

  const mutation = useUpdateSchedule();

  const onSubmit = () =>
    mutation.mutate(
      { id: schedule.id, dto: { name, cron, repositories, concurrent } },
      { onSuccess: () => onClose() },
    );
</script>

<FormModal icon={modalIcon()}
  title={$t({ message: "Edit {name}", values: { name: schedule.name } })}
  size="large"
  disabled={name.length === 0 ||
    !isValidCron(cron) ||
    repositories.length === 0 ||
    mutation.isPending}
  {onSubmit}
  {onClose}
>
  <Stack gap={4}>
    <Field label={$t`Name`}>
      <Input bind:value={name} />
    </Field>
    <ScheduleEditor bind:cron />

    <RepositoryPicker bind:repositories />

    {#if repositories.length > 1}
      <Field
        label={$t`Run backups at the same time`}
        description={$t`Off: one after another, in the order above.`}
      >
        <Switch bind:checked={concurrent} />
      </Field>
    {/if}
  </Stack>
</FormModal>
