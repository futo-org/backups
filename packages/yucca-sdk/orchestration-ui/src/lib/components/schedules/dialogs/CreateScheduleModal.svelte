<script lang="ts">
  import { modalIcon } from "$lib/host";
  import { useCreateSchedule } from "$lib/services/schedule.service";
  import { isValidCron } from "$lib/utils/cron";
  import { Field, FormModal, Input, Stack, Switch } from "@immich/ui";
  import ScheduleEditor from "../ScheduleEditor.svelte";
  import RepositoryPicker from "../RepositoryPicker.svelte";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    onClose: () => void;
  };

  const { onClose }: Props = $props();

  let name = $state("");
  let cron = $state("@daily");
  let repositories = $state<string[]>([]);
  let concurrent = $state(false);

  const mutation = useCreateSchedule();

  const onSubmit = () =>
    mutation.mutate(
      { name, cron, repositories, concurrent },
      { onSuccess: () => onClose() },
    );
</script>

<FormModal icon={modalIcon()}
  title={$t`Create schedule`}
  size="large"
  disabled={name.length === 0 ||
    !isValidCron(cron) ||
    repositories.length === 0 ||
    mutation.isPending}
  {onSubmit}
  {onClose}
>
  <Stack gap={4}>
    <Field
      label={$t`Name`}
      description={$t`Give this schedule a name`}
    >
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
