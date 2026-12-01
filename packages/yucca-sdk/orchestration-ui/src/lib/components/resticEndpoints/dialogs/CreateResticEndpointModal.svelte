<script lang="ts">
  import type { ResticEndpointSecretResponseDto } from "$lib/fetch-client";
  import { useCreateResticEndpoint } from "$lib/services/resticEndpoint.service";
  import { Field, FormModal, Input, Stack, Switch } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    onClose: (created?: ResticEndpointSecretResponseDto) => void;
  };

  const { onClose }: Props = $props();

  const namePattern = /^[a-z0-9][a-z0-9_-]{0,62}$/;

  let name = $state("");
  let appendOnly = $state(false);

  const mutation = useCreateResticEndpoint();

  const onSubmit = () =>
    mutation.mutate({ name, appendOnly }, { onSuccess: (created) => onClose(created) });
</script>

<FormModal
  title={$t`Create A Restic Endpoint`}
  size="large"
  disabled={!namePattern.test(name) || mutation.isPending}
  {onSubmit}
  onClose={() => onClose()}
>
  <Stack gap={4}>
    <Field
      label={$t`Name`}
      description={$t`Lowercase letters, digits, dashes and underscores. It becomes the username in the restic URL and the repository name in FUTO Backups.`}
    >
      <Input bind:value={name} placeholder="laptop" />
    </Field>

    <Field
      label={$t`Append-only`}
      description={$t`Clients can add snapshots but never delete or prune them, which protects backups from ransomware or a compromised machine. Turning this off later requires contacting support.`}
      color="primary"
    >
      <Switch bind:checked={appendOnly} />
    </Field>
  </Stack>
</FormModal>
