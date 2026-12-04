<script lang="ts">
  import { modalIcon } from "$lib/host";
  import Suspense from "$lib/components/util/Suspense.svelte";
  import { type LocalRepositoryDto } from "$lib/fetch-client";
  import {
    useCheckImportRepository,
    useImportRepository,
  } from "$lib/services/repository.service";
  import {
    Alert,
    Button,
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

  const unreadable = $derived(check.data?.readable === false);
  const storageOffline = $derived(
    unreadable && repository.backends?.primary.online === false,
  );
  const notARepository = $derived(
    unreadable && check.data?.reason === "not-a-repository",
  );
  const needsKey = $derived(unreadable && !storageOffline && !notARepository);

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

<FormModal icon={modalIcon()}
  title={$t({ message: "Import {name}", values: { name: repository.name } })}
  submitText={$t`Import`}
  disabled={!check.data ||
    storageOffline ||
    notARepository ||
    (needsKey && !key) ||
    mutation.isPending}
  {onSubmit}
  {onClose}
>
  <Suspense
    query={check}
    errorMessage={$t`Couldn't check this backup. Try again later.`}
  >
    <Stack gap={4}>
      {#if check.data?.readable}
        <Text>{$t`Repository is readable and accessible!`}</Text>
      {:else if storageOffline}
        <Alert
          color="danger"
          title={$t`Can't reach where this backup is stored`}
        >
          <Text size="small">
            {$t`Check that the storage is online and reachable from this machine, then try again.`}
          </Text>
        </Alert>
      {:else if notARepository}
        <Alert color="danger" title={$t`There is no backup here`}>
          <Text size="small">
            {$t`This folder in your storage isn't a FUTO Backups or restic backup, so there is nothing to import. No key will open it.`}
          </Text>
        </Alert>
      {:else}
        {#if check.data?.reason === "wrong-key"}
          <Alert
            color="warning"
            title={$t`This backup uses a different recovery key`}
          >
            <Text size="small">
              {$t`It was most likely made on another machine, or before this machine was set up again with a new recovery key. Enter the key it was made with to import it.`}
            </Text>
          </Alert>
        {:else}
          <Alert color="warning" title={$t`Can't open this backup`}>
            <Text size="small">
              {$t`It may have been made with a different recovery key, or the storage may be unavailable right now. If it was made on another machine, enter the key it was made with. Otherwise check the storage and try again.`}
            </Text>
          </Alert>
        {/if}
        <Button
          class="w-fit"
          href="https://docs.futo.cloud/guides/recovery-key"
          target="_blank"
          size="small"
          shape="round"
          variant="outline"
        >
          {$t`About recovery keys`}
        </Button>
        <Field
          label={$t`Repository key`}
          description={$t`The recovery key of the FUTO Backups instance that created it, or its restic password.`}
          required
        >
          <PasswordInput bind:value={key} autocomplete="off" />
        </Field>
      {/if}
      {#if !storageOffline && !notARepository}
        <Field
          label={$t`Restore only`}
          description={$t`Restore from this repository without ever backing up to it`}
        >
          <Checkbox bind:checked={restoreOnly} aria-label={$t`Restore only`} />
        </Field>
      {/if}
    </Stack>
  </Suspense>
</FormModal>
