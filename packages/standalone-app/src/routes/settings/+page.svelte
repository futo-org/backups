<script lang="ts">
  import { GlobalSettings } from '@futo-org/backups-orchestrator-ui';
  import { Heading, Text } from '@immich/ui';
  import { appVersion } from '$lib/version';
</script>

<Heading tag="h1" size="medium" class="mb-4">Settings</Heading>

<GlobalSettings />

<Text size="small" color="muted" class="pt-4 text-center">FUTO Backups {appVersion}</Text>
