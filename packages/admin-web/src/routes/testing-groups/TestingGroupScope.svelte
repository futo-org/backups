<script lang="ts">
  import type { TestingGroupDto } from '$lib/api/fetch-client';
  import { Badge } from '@immich/ui';
  import { stageColor } from '../features/stage';

  type Props = { group: Pick<TestingGroupDto, 'stage' | 'flags'> };

  const { group }: Props = $props();
</script>

<div class="flex flex-wrap items-center gap-1">
  {#if group.stage}
    <Badge size="small" color={stageColor(group.stage)}>{group.stage} and riper</Badge>
  {/if}
  {#each group.flags as flag (flag)}
    <Badge size="small" color="secondary"><span class="font-mono">{flag}</span></Badge>
  {/each}
</div>
