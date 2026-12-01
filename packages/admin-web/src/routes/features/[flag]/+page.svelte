<script lang="ts">
  import { page } from '$app/state';
  import {
    clearUserFeature,
    enableFeatureBatch,
    listFeatures,
    listFeatureUsers,
    type FeatureFlagDefDto,
    type FeatureUserDto,
  } from '$lib/api/fetch-client';
  import BooleanBadge from '$lib/components/BooleanBadge.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import PageHeader from '$lib/components/PageHeader.svelte';
  import { formatDateTime, formatNumber, formatRelative } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import {
    Alert,
    Badge,
    Button,
    IconButton,
    Link,
    modalManager,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableHeading,
    TableRow,
    Text,
    toastManager,
  } from '@immich/ui';
  import {
    mdiAccountMultiplePlusOutline,
    mdiAccountPlusOutline,
    mdiCloseCircleOutline,
    mdiPencilOutline,
  } from '@mdi/js';
  import { stageColor } from '../stage';
  import FeatureEnableBatchModal from './FeatureEnableBatchModal.svelte';
  import FeatureUserOverrideModal from './FeatureUserOverrideModal.svelte';

  const flag = $derived(page.params.flag ?? '');

  let definition = $state<FeatureFlagDefDto | null>(null);
  let users = $state<FeatureUserDto[]>([]);
  let loaded = $state(false);
  let lastBatch = $state<FeatureUserDto[] | null>(null);

  const enabledCount = $derived(users.filter((user) => user.value).length);

  let failed = $state(false);

  const load = async (key: string) => {
    loaded = false;
    failed = false;
    try {
      const [{ flags }, { items }] = await Promise.all([listFeatures(), listFeatureUsers(key)]);
      if (key !== flag) {
        return;
      }
      definition = flags.find((candidate) => candidate.key === key) ?? null;
      users = items;
      loaded = true;
    } catch (error) {
      if (key !== flag) {
        return;
      }
      failed = true;
      handleError(error, 'Failed to load the feature flag');
    }
  };

  $effect(() => {
    lastBatch = null;
    void load(flag);
  });

  const enableBatch = async () => {
    const count = await modalManager.show(FeatureEnableBatchModal, { flag });
    if (!count) {
      return;
    }
    const confirmed = await modalManager.showDialog({
      title: 'Enable feature',
      prompt: `Turn ${flag} on for up to ${count} of the oldest users without an override?`,
      confirmText: 'Enable',
    });
    if (!confirmed) {
      return;
    }
    try {
      const { enabled } = await enableFeatureBatch(flag, { count });
      lastBatch = enabled;
      toastManager.success(`Enabled for ${enabled.length} user${enabled.length === 1 ? '' : 's'}`);
      await load(flag);
    } catch (error) {
      handleError(error, 'Failed to enable the feature');
    }
  };

  const setForUser = async (user?: FeatureUserDto) => {
    const override = await modalManager.show(FeatureUserOverrideModal, {
      flag,
      description: definition?.description,
      user: user && { id: user.userId, email: user.email },
      value: user?.value ?? !definition?.default,
      reason: user?.reason ?? undefined,
    });
    if (override) {
      toastManager.success(`${flag} set to ${override.value ? 'on' : 'off'} for ${override.email}`);
      await load(flag);
    }
  };

  const clearForUser = async (user: FeatureUserDto) => {
    const fallback = definition?.default ?? false;
    const confirmed = await modalManager.showDialog({
      title: 'Clear override',
      prompt: `Clear the ${flag} override for ${user.email}? They fall back to the default (${fallback ? 'on' : 'off'}).`,
      confirmText: 'Clear',
      confirmColor: 'danger',
    });
    if (!confirmed) {
      return;
    }
    try {
      await clearUserFeature(user.userId, flag);
      toastManager.success('Override cleared');
      await load(flag);
    } catch (error) {
      handleError(error, 'Failed to clear the override');
    }
  };
</script>

<PageHeader title={flag} description={definition?.description} back={{ href: '/features', label: 'Feature flags' }}>
  {#snippet actions()}
    <Button
      variant="outline"
      leadingIcon={mdiAccountPlusOutline}
      disabled={!definition || definition.stage === 'retired'}
      onclick={() => setForUser()}>Set for a user</Button
    >
    <Button
      leadingIcon={mdiAccountMultiplePlusOutline}
      disabled={!definition || definition.stage === 'retired'}
      onclick={enableBatch}>Enable for oldest users</Button
    >
  {/snippet}
</PageHeader>

{#if definition}
  <div class="mb-6 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
    <span class="flex items-center gap-2"
      >Stage <Badge size="small" color={stageColor(definition.stage)}>{definition.stage}</Badge></span
    >
    <span class="flex items-center gap-2">Default <BooleanBadge value={definition.default} yes="On" no="Off" /></span>
    <span>Since <span class="font-mono">{definition.since}</span></span>
    <span>{formatNumber(users.length)} overrides, {formatNumber(enabledCount)} on</span>
  </div>
  {#if definition.default}
    <Alert color="info" class="mb-6">
      This flag is on by default, so enabling it in a batch changes nothing users see; it only pins them against a
      future default flip.
    </Alert>
  {/if}
{:else if loaded}
  <Alert color="warning" class="mb-6">{flag} is not in the flag registry.</Alert>
{/if}

{#if lastBatch}
  <Alert color="success" title="Batch enabled" class="mb-6" closable onClose={() => (lastBatch = null)}>
    {#if lastBatch.length === 0}
      No users without an override were left to enable.
    {:else}
      <Text size="small">Enabled for {lastBatch.length}: {lastBatch.map((user) => user.email).join(', ')}</Text>
    {/if}
  </Alert>
{/if}

{#if users.length === 0}
  <EmptyState
    loading={!loaded && !failed}
    {failed}
    onRetry={() => load(flag)}
    message="No user has an override for this flag."
  />
{:else}
  <div class="overflow-x-auto">
    <Table striped spacing="small">
      <TableHeader>
        <TableHeading>User</TableHeading>
        <TableHeading>Value</TableHeading>
        <TableHeading>Set by</TableHeading>
        <TableHeading>Reason</TableHeading>
        <TableHeading>Updated</TableHeading>
        <TableHeading class="w-24"><span class="sr-only">Actions</span></TableHeading>
      </TableHeader>
      <TableBody>
        {#each users as user (user.userId)}
          <TableRow>
            <TableCell class="break-all"><Link href="/users/{user.userId}">{user.email}</Link></TableCell>
            <TableCell><BooleanBadge value={user.value} yes="On" no="Off" /></TableCell>
            <TableCell class="break-all">{user.setBy}</TableCell>
            <TableCell>{user.reason ?? '—'}</TableCell>
            <TableCell title={formatDateTime(user.updatedAt)}>{formatRelative(user.updatedAt)}</TableCell>
            <TableCell>
              <div class="flex">
                {#if definition}
                  <IconButton
                    icon={mdiPencilOutline}
                    aria-label="Edit the override for {user.email}"
                    variant="ghost"
                    color="secondary"
                    size="small"
                    onclick={() => setForUser(user)}
                  />
                {/if}
                <IconButton
                  icon={mdiCloseCircleOutline}
                  aria-label="Clear the override for {user.email}"
                  variant="ghost"
                  color="danger"
                  size="small"
                  onclick={() => clearForUser(user)}
                />
              </div>
            </TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  </div>
{/if}
