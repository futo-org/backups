<script lang="ts">
  import { Link, Text } from '@immich/ui';

  const { userId, email }: { userId: string | null; email: string | null } = $props();
</script>

{#if userId}
  <Link href="/users/{userId}">{email ?? userId}</Link>
{:else}
  <Text color="muted" size="small">Deleted user</Text>
{/if}
