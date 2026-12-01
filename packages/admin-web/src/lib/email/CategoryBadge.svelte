<script lang="ts">
  import type { EmailCategory } from '$lib/api/fetch-client';
  import { Badge } from '@immich/ui';

  type Props = { category: EmailCategory | null };

  const { category }: Props = $props();
</script>

{#if category}
  <Badge size="small" color={category === 'marketing' ? 'warning' : 'info'}>
    {category === 'marketing' ? 'Marketing' : 'Transactional'}
  </Badge>
{:else}
  <Badge size="small" color="secondary">No category</Badge>
{/if}
