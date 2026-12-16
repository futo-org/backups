<script lang="ts">
  import { modalIcon } from "$lib/host";
  import type { ResticEndpointSecretResponseDto } from "$lib/fetch-client";
  import {
    toResticEndpointName,
    useCreateResticEndpoint,
    useResticEndpointRepositories,
  } from "$lib/services/resticEndpoint.service";
  import { formatBytes } from "$lib/utils/format";
  import {
    Alert,
    Field,
    FormModal,
    Input,
    Select,
    Stack,
    Switch,
    Text,
  } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    onClose: (
      created?: ResticEndpointSecretResponseDto & { newRepository: boolean },
    ) => void;
  };

  const { onClose }: Props = $props();

  const NEW_REPOSITORY = "new";
  const namePattern = /^[a-z0-9][a-z0-9_-]{0,62}$/;

  let name = $state("");
  let nameEdited = $state(false);
  let appendOnly = $state(false);
  let repositoryId = $state(NEW_REPOSITORY);

  const mutation = useCreateResticEndpoint();
  const repositoriesQuery = useResticEndpointRepositories();

  const repositories = $derived(repositoriesQuery.data?.repositories ?? []);
  const existing = $derived(
    repositories.find((repository) => repository.id === repositoryId),
  );

  const repositoryOptions = $derived([
    { value: NEW_REPOSITORY, label: $t`Create a new repository` },
    ...repositories.map((repository) => ({
      value: repository.id,
      label: `${repository.name} · ${repository.connectionName ?? repository.connectionType} · ${formatBytes(repository.sizeBytes)}`,
    })),
  ]);

  const onRepositoryChange = (value: string) => {
    repositoryId = value;
    const selected = repositories.find((repository) => repository.id === value);
    if (!nameEdited) {
      name = selected ? toResticEndpointName(selected.name) : "";
    }
  };

  const onSubmit = () =>
    mutation.mutate(
      existing
        ? { name, repositoryId: existing.id }
        : { name, appendOnly },
      {
        onSuccess: (created) =>
          onClose({ ...created, newRepository: !existing }),
      },
    );
</script>

<FormModal icon={modalIcon()}
  title={$t`Create restic endpoint`}
  size="large"
  disabled={!namePattern.test(name) || mutation.isPending}
  {onSubmit}
  onClose={() => onClose()}
>
  <Stack gap={4}>
    <Field
      label={$t`Repository`}
      description={$t`Create a new repository, or serve one already in your FUTO Backups account, for example to restore from it on another machine.`}
      color="primary"
    >
      <Select
        options={repositoryOptions}
        value={repositoryId}
        onChange={onRepositoryChange}
      />
    </Field>

    <Field
      label={$t`Name`}
      invalid={name !== "" && !namePattern.test(name)}
      description={existing
        ? $t`Lowercase letters, digits, dashes and underscores. It becomes the username in the restic URL.`
        : $t`Lowercase letters, digits, dashes and underscores. It becomes the username in the restic URL and the repository name in FUTO Backups.`}
    >
      <Input
        bind:value={name}
        oninput={() => (nameEdited = true)}
        placeholder="laptop"
      />
    </Field>

    {#if existing}
      <Text size="small" color="muted"
        >{existing.appendOnly
          ? $t`This repository is append-only, so the endpoint is too: clients can add snapshots but never delete or prune them.`
          : $t`This repository is not append-only, so clients of the endpoint can delete and prune its snapshots.`}</Text
      >

      {#if !existing.thisInstance && !existing.appendOnly}
        <Alert color="warning">
          <Text class="grow"
            >{$t`This repository belongs to another connection. Clients of the endpoint can delete snapshots that connection made, and pruning from the endpoint can conflict with its own retention.`}</Text
          >
        </Alert>
      {/if}
    {:else}
      <Field
        label={$t`Append-only`}
        description={$t`Clients can add snapshots but never delete or prune them, which protects backups from ransomware or a compromised machine. Turning this off later requires contacting support.`}
        color="primary"
      >
        <Switch bind:checked={appendOnly} />
      </Field>
    {/if}
  </Stack>
</FormModal>
