<script lang="ts">
  import { Container } from "@immich/ui";
  import SettingsApiKeys from "./SettingsApiKeys.svelte";
  import SettingsBackends from "./SettingsBackends.svelte";
  import SettingsBandwidth from "./SettingsBandwidth.svelte";
  import SettingsBilling from "./SettingsBilling.svelte";
  import SettingsSupportMode from "./SettingsSupportMode.svelte";
</script>

<Container size="large" center>
  <SettingsBackends />
  <SettingsBilling />
  <SettingsBandwidth />
  <SettingsSupportMode />
  <SettingsApiKeys />
</Container>
