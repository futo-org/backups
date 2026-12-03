<script lang="ts">
  import { GlobalSettings } from '@futo-org/backups-orchestrator-ui';
  import { Text } from '@immich/ui';
  import { appVersion } from '$lib/version';
</script>

<GlobalSettings />

<Text size="small" color="muted" class="pt-4 text-center">FUTO Backups {appVersion}</Text>
