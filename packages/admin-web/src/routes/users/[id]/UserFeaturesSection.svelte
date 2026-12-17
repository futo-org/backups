<script lang="ts">
  import {
    clearUserFeature,
    getUserFeatures,
    listFeatures,
    type FeatureFlagDefDto,
    type FeatureOverrideDto,
    type UserTestingGroupDto,
  } from '$lib/api/fetch-client';
  import BooleanBadge from '$lib/components/BooleanBadge.svelte';
  import EmptyState from '$lib/components/EmptyState.svelte';
  import { formatDateTime, formatRelative } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import {
    Badge,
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
  import { mdiCloseCircleOutline, mdiPencilOutline } from '@mdi/js';
  import { onMount } from 'svelte';
  import UserFeatureOverrideModal from './UserFeatureOverrideModal.svelte';
  import UserSection from './UserSection.svelte';

  type Props = { userId: string; class?: string };

  type FlagRow = {
    key: string;
    definition: FeatureFlagDefDto | undefined;
    value: boolean;
    override: FeatureOverrideDto | undefined;
    groups: UserTestingGroupDto[];
  };

  const { userId, class: className }: Props = $props();

  let rows = $state<FlagRow[] | null>(null);
  let failed = $state(false);

  const load = async () => {
    failed = false;
    try {
      const [{ features, overrides, testingGroups }, { flags }] = await Promise.all([
        getUserFeatures(userId),
        listFeatures(),
      ]);
      const definitions = new Map(flags.map((flag) => [flag.key, flag]));
      const overridesByFlag = new Map(overrides.map((override) => [override.flag, override]));
      const keys = [
        ...new Set([
          ...flags.map((flag) => flag.key),
          ...Object.keys(features),
          ...overrides.map((override) => override.flag),
        ]),
      ];
      rows = keys.map((key) => {
        const definition = definitions.get(key);
        const override = overridesByFlag.get(key);
        return {
          key,
          definition,
          override,
          groups: testingGroups.filter((group) => group.grantedFlags.includes(key)),
          value: features[key] ?? override?.value ?? definition?.default ?? false,
        };
      });
    } catch (error) {
      failed = rows === null;
      handleError(error, 'Failed to load feature flags');
    }
  };

  onMount(() => load());

  const setOverride = async (row: FlagRow) => {
    const override = await modalManager.show(UserFeatureOverrideModal, {
      userId,
      flag: row.key,
      description: row.definition?.description,
      value: row.value,
      reason: row.override?.reason ?? '',
    });
    if (override) {
      toastManager.success(`${row.key} set to ${override.value ? 'on' : 'off'}`);
      await load();
    }
  };

  const clearOverride = async (row: FlagRow) => {
    const fallback = row.groups.length > 0 || (row.definition?.default ?? false);
    const source = row.groups.length > 0 ? 'their testing groups' : 'the default';
    const confirmed = await modalManager.showDialog({
      title: 'Clear override',
      prompt: `Clear the ${row.key} override? The user falls back to ${source} (${fallback ? 'on' : 'off'}).`,
      confirmText: 'Clear',
      confirmColor: 'danger',
    });
    if (!confirmed) {
      return;
    }
    try {
      await clearUserFeature(userId, row.key);
      toastManager.success('Override cleared');
      await load();
    } catch (error) {
      handleError(error, 'Failed to clear the override');
    }
  };
</script>

<UserSection title="Feature flags" class={className}>
  {#if !rows || rows.length === 0}
    <EmptyState loading={!rows && !failed} {failed} onRetry={load} message="No feature flags are registered." />
  {:else}
    <div class="overflow-x-auto">
      <Table striped spacing="small">
        <TableHeader>
          <TableHeading>Flag</TableHeading>
          <TableHeading>Value</TableHeading>
          <TableHeading>Source</TableHeading>
          <TableHeading>Override</TableHeading>
          <TableHeading class="w-24"><span class="sr-only">Actions</span></TableHeading>
        </TableHeader>
        <TableBody>
          {#each rows as row (row.key)}
            <TableRow>
              <TableCell>
                <div class="flex flex-col gap-1">
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="font-mono">{row.key}</span>
                    {#if row.definition}
                      <Badge size="small" color="secondary">{row.definition.stage}</Badge>
                    {:else}
                      <Badge size="small" color="warning">unregistered</Badge>
                    {/if}
                  </div>
                  {#if row.definition?.description}
                    <Text size="small" color="muted">{row.definition.description}</Text>
                  {/if}
                </div>
              </TableCell>
              <TableCell><BooleanBadge value={row.value} yes="On" no="Off" /></TableCell>
              <TableCell>
                <div class="flex flex-wrap gap-1">
                  {#if row.override}
                    <Badge size="small" color="primary">Override</Badge>
                  {:else if row.groups.length === 0}
                    <Badge size="small" color="secondary">Default</Badge>
                  {/if}
                  {#each row.groups as group (group.id)}
                    <Link href="/testing-groups/{group.id}">
                      <Badge size="small" color="info">{group.name}</Badge>
                    </Link>
                  {/each}
                </div>
              </TableCell>
              <TableCell>
                {#if row.override}
                  <div class="flex flex-col text-sm">
                    <span class="break-all">by {row.override.setBy}</span>
                    {#if row.override.reason}
                      <span class="text-gray-500 dark:text-gray-400">{row.override.reason}</span>
                    {/if}
                    <span title={formatDateTime(row.override.updatedAt)}>{formatRelative(row.override.updatedAt)}</span>
                  </div>
                {:else}
                  —
                {/if}
              </TableCell>
              <TableCell>
                <div class="flex">
                  {#if row.definition}
                    <IconButton
                      icon={mdiPencilOutline}
                      aria-label="Set override for {row.key}"
                      variant="ghost"
                      color="secondary"
                      size="small"
                      onclick={() => setOverride(row)}
                    />
                  {/if}
                  {#if row.override}
                    <IconButton
                      icon={mdiCloseCircleOutline}
                      aria-label="Clear override for {row.key}"
                      variant="ghost"
                      color="danger"
                      size="small"
                      onclick={() => clearOverride(row)}
                    />
                  {/if}
                </div>
              </TableCell>
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </div>
  {/if}
</UserSection>
