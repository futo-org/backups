<script lang="ts">
  import { Badge } from '@immich/ui';

  type Props = { disabled: boolean };

  const { disabled }: Props = $props();
</script>

<Badge size="small" color={disabled ? 'danger' : 'success'}>{disabled ? 'Disabled' : 'Active'}</Badge>
