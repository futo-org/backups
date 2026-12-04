<script lang="ts">
  import { modalIcon } from "$lib/host";
  import BackendsList from "$lib/components/backends/BackendsList.svelte";
  import ExcludeField from "$lib/components/backups/ExcludeField.svelte";
  import RetentionPolicyField, {
    defaultRetentionPolicy,
  } from "$lib/components/backups/RetentionPolicyField.svelte";
  import PathListField from "$lib/components/ui/PathListField.svelte";
  import type { LocalRepositoryDto, RetentionPolicyDto } from "$lib/fetch-client";
  import {
    handleDisableWormRepository,
    useCreateRepository,
    useUpdateRepository,
  } from "$lib/services/repository.service";
  import { commonParent } from "$lib/utils/path";
  import {
    Button,
    Checkbox,
    Field,
    FormModal,
    Input,
    Stack,
    Text,
  } from "@immich/ui";
  import { SvelteSet } from "svelte/reactivity";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    repository?: LocalRepositoryDto;
    onClose: () => void;
  };

  let { repository, onClose }: Props = $props();

  // svelte-ignore state_referenced_locally
  let name = $state(repository?.name ?? "");
  let worm = $state(false);
  // svelte-ignore state_referenced_locally
  const paths = new SvelteSet(repository?.configuration?.paths ?? []);
  // svelte-ignore state_referenced_locally
  const excludePaths = new SvelteSet(
    repository?.configuration?.excludePaths ?? [],
  );
  // svelte-ignore state_referenced_locally
  const excludePatterns = new SvelteSet(
    repository?.configuration?.excludePatterns ?? [],
  );
  // svelte-ignore state_referenced_locally
  let retentionPolicy = $state<RetentionPolicyDto | null>(
    repository
      ? (repository.configuration?.retentionPolicy ?? null)
      : defaultRetentionPolicy,
  );
  // svelte-ignore state_referenced_locally
  let restoreOnly = $state(repository?.configuration?.restoreOnly ?? false);
  let submitted = $state(false);

  const local = $derived(
    !repository || typeof repository.configuration === "object",
  );
  const wormEnforced = $derived(
    !repository || !local || repository.backends?.primary.type === "yucca",
  );
  const writeOnce = $derived(Boolean(repository?.worm) || worm);
  const createMutation = useCreateRepository();
  const updateMutation = useUpdateRepository();
  const pending = $derived(
    createMutation.isPending || updateMutation.isPending,
  );

  const onSubmit = () => {
    if (pending) return;
    submitted = true;
    if (!name.trim() || (!repository && paths.size === 0)) return;

    if (repository) {
      updateMutation.mutate(
        {
          id: repository.id,
          dto: {
            name,
            paths: [...paths],
            ...(worm && { worm }),
            ...(local && {
              excludePaths: [...excludePaths],
              excludePatterns: [...excludePatterns],
              retentionPolicy: writeOnce ? null : retentionPolicy,
              restoreOnly,
            }),
          },
          local,
        },
        { onSuccess: onClose },
      );
    } else {
      createMutation.mutate(
        {
          name,
          worm,
          paths: [...paths],
          excludePaths: [...excludePaths],
          excludePatterns: [...excludePatterns],
          retentionPolicy: worm ? null : retentionPolicy,
        },
        { onSuccess: onClose },
      );
    }
  };
</script>

<FormModal icon={modalIcon()}
  title={repository
    ? $t({ message: "Configure {name}", values: { name: repository.name } })
    : $t`Create backup`}
  size="large"
  disabled={pending}
  {onSubmit}
  {onClose}
>
  <Stack gap={4}>
    <Field
      label={$t`Name`}
      description={repository
        ? undefined
        : $t`A memorable name for this backup`}
      invalid={submitted && !name.trim()}
    >
      <Input
        bind:value={name}
        disabled={pending}
        aria-invalid={submitted && !name.trim()}
      />
    </Field>
    {#if submitted && !name.trim()}
      <Text role="alert" color="danger" size="small">
        {$t`Enter a name for this backup`}
      </Text>
    {/if}

    {#if !repository?.worm && wormEnforced}
      <Field
        label={$t`Write once (WORM)`}
        description={$t`Prevent anything being deleted`}
      >
        <Checkbox
          bind:checked={worm}
          disabled={pending}
          aria-label={$t`Write once (WORM)`}
        />
      </Field>
    {:else if repository?.worm}
      <div>
        <Text size="small" fontWeight="medium">{$t`Write once (WORM)`}</Text>
        <Text color="secondary" size="small" class="mt-1 mb-2">
          {$t`Prevent anything being deleted`}
        </Text>
        <Button
          color="secondary"
          variant="outline"
          shape="round"
          size="small"
          disabled={pending}
          onclick={() => handleDisableWormRepository(repository.id, local)}
        >
          {$t`Disable write-only`}
        </Button>
      </div>
    {/if}

    {#if repository && local}
      <Field
        label={$t`Restore only`}
        description={$t`Restore from this repository without ever backing up to it`}
      >
        <Checkbox
          bind:checked={restoreOnly}
          disabled={pending}
          aria-label={$t`Restore only`}
        />
      </Field>
    {/if}

    {#if local && !restoreOnly}
      <fieldset disabled={pending} class="min-w-0">
        <legend class="text-sm font-medium">{$t`Backup paths`}</legend>
        <Text color="secondary" size="small" class="mt-1 mb-2">
          {$t`Select files and folders to include in this backup.`}
        </Text>
        <PathListField
          {paths}
          addLabel={$t`Add path`}
          manageLabel={$t`Add first path`}
          pickerTitle={$t`Backup paths`}
          pickerDescription={$t`Select files and folders to include in this backup.`}
        />
      </fieldset>
      {#if submitted && !repository && paths.size === 0}
        <Text role="alert" color="danger" size="small">
          {$t`Select at least one backup path`}
        </Text>
      {/if}

      <fieldset disabled={pending} class="min-w-0">
        <ExcludeField
          paths={excludePaths}
          patterns={excludePatterns}
          initialPath={commonParent([...paths])}
        />
      </fieldset>

      <fieldset disabled={pending} class="min-w-0">
        <RetentionPolicyField
          bind:policy={retentionPolicy}
          disabled={writeOnce}
        />
      </fieldset>
    {/if}

    {#if repository}
      <BackendsList {repository} />
    {/if}
  </Stack>
</FormModal>
