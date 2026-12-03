<script lang="ts">
  import Suspense from "$lib/components/util/Suspense.svelte";
  import { type LocalRepositoryDto } from "$lib/fetch-client";
  import {
    useCheckImportRepository,
    useImportRepository,
  } from "$lib/services/repository.service";
  import {
    Checkbox,
    Field,
    FormModal,
    modalManager,
    PasswordInput,
    Stack,
    Text,
  } from "@immich/ui";
  import ConfigureRepositoryModal from "./ConfigureRepositoryModal.svelte";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    onClose: () => void;
    repository: LocalRepositoryDto;
  };

  let { onClose, repository }: Props = $props();

  let key = $state("");
  let restoreOnly = $state(false);

  // svelte-ignore state_referenced_locally
  const check = useCheckImportRepository(
    repository.id,
    repository.backends!.primary.id,
  );

  const mutation = useImportRepository();

  const needsKey = $derived(check.data?.readable === false);

  const onSubmit = () =>
    mutation.mutate(
      {
        id: repository.id,
        backendId: repository.backends!.primary.id,
        key: needsKey ? key : undefined,
        restoreOnly,
      },
      {
        onSuccess: ({ repository: created }) => {
          onClose();

          if (restoreOnly) {
            return;
          }

          modalManager.open(ConfigureRepositoryModal, {
            repository: {
              ...created,
              configuration: created.configuration!,
            },
          });
        },
      },
    );
</script>

<FormModal
  title={$t({ message: "Import {name}", values: { name: repository.name } })}
  submitText={$t`Import`}
  disabled={!check.data || (needsKey && !key) || mutation.isPending}
  {onSubmit}
  {onClose}
>
  <Suspense query={check}>
    <Stack gap={4}>
      {#if check.data?.readable}
        <Text>{$t`Repository is readable and accessible!`}</Text>
      {:else}
        <Text>
          {$t`This repository was created elsewhere, so the recovery key of this instance can't open it.`}
        </Text>
        <Field
          label={$t`Repository key`}
          description={$t`The recovery key of the FUTO Backups instance that created it, or its restic password.`}
          required
        >
          <PasswordInput bind:value={key} autocomplete="off" />
        </Field>
      {/if}
      <Field
        label={$t`Restore only`}
        description={$t`Restore from this repository without ever backing up to it`}
      >
        <Checkbox bind:checked={restoreOnly} aria-label={$t`Restore only`} />
      </Field>
    </Stack>
  </Suspense>
</FormModal>
