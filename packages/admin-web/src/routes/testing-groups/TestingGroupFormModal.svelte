<script lang="ts">
  import {
    createTestingGroup,
    listFeatures,
    updateTestingGroup,
    type FeatureFlagDefDto,
    type TestingGroupDto,
  } from '$lib/api/fetch-client';
  import { handleError } from '$lib/utils/handle-error';
  import { Field, FormModal, Input, MultiSelect, Select, Switch } from '@immich/ui';
  import { mdiFlaskOutline } from '@mdi/js';
  import { onMount, untrack } from 'svelte';

  type Props = { group?: TestingGroupDto; onClose: (group?: TestingGroupDto) => void };

  const { group, onClose }: Props = $props();

  const NO_STAGE = 'none';

  let name = $state(untrack(() => group?.name ?? ''));
  let description = $state(untrack(() => group?.description ?? ''));
  let stage = $state<string>(untrack(() => group?.stage ?? NO_STAGE));
  let flags = $state<string[]>(untrack(() => [...(group?.flags ?? [])]));
  let discordTesterRole = $state(untrack(() => group?.discordTesterRole ?? false));
  let registry = $state<FeatureFlagDefDto[]>([]);

  onMount(async () => {
    try {
      ({ flags: registry } = await listFeatures());
    } catch (error) {
      handleError(error, 'Failed to load feature flags');
    }
  });

  const stageOptions = [
    { value: NO_STAGE, label: 'No stage, only the flags below' },
    { value: 'experimental', label: 'experimental (also gets beta and ga)' },
    { value: 'beta', label: 'beta (also gets ga)' },
    { value: 'ga', label: 'ga' },
  ];

  const flagOptions = $derived(
    registry
      .filter((flag) => flag.stage !== 'retired' || flags.includes(flag.key))
      .map((flag) => ({ value: flag.key, label: `${flag.key} (${flag.stage})` })),
  );

  const trimmedName = $derived(name.trim());
  const scopeEmpty = $derived(stage === NO_STAGE && flags.length === 0);

  const onSubmit = async () => {
    const body = {
      name: trimmedName,
      description: description.trim() || null,
      stage: stage === NO_STAGE ? null : (stage as TestingGroupDto['stage']),
      flags,
      discordTesterRole,
    };
    try {
      const response = group ? await updateTestingGroup(group.id, body) : await createTestingGroup(body);
      onClose(response.group);
    } catch (error) {
      handleError(error, group ? 'Failed to update the testing group' : 'Failed to create the testing group');
    }
  };
</script>

<FormModal
  title={group ? `Edit ${group.name}` : 'Create testing group'}
  icon={mdiFlaskOutline}
  submitText={group ? 'Save' : 'Create'}
  disabled={!trimmedName || trimmedName.length > 100 || description.length > 500 || scopeEmpty}
  {onClose}
  {onSubmit}
>
  <div class="flex flex-col gap-4">
    <Field label="Name" required description="Shown to users on the invite page and in the welcome email.">
      <Input bind:value={name} maxlength={100} placeholder="Early adopters" />
    </Field>
    <Field label="Description" description="Optional; shown to users on the invite page.">
      <Input bind:value={description} maxlength={500} placeholder="Try new features before everyone else." />
    </Field>
    <Field
      label="Stage"
      description="Members get every registered flag at this stage or a riper one, including flags added later."
    >
      <Select options={stageOptions} value={stage} onChange={(value: string) => (stage = value)} />
    </Field>
    <Field
      label="Feature flags"
      invalid={scopeEmpty}
      description="Granted on top of the stage. Pick a stage, flags, or both. A per-user override still wins."
    >
      <MultiSelect options={flagOptions} bind:values={flags} placeholder="No specific flags" />
    </Field>
    <Field
      label="Discord tester role"
      description="The bot gives members with a linked Discord account the FUTO Backups Testers role. It never removes the role."
    >
      <Switch bind:checked={discordTesterRole} />
    </Field>
  </div>
</FormModal>
