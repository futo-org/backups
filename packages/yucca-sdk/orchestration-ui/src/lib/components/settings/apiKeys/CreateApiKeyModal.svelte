<script lang="ts">
  import { modalIcon } from "$lib/host";
  import type { ApiKeyCreateResponseDto } from "$lib/fetch-client";
  import { useCreateApiKey } from "$lib/services/apiKey.service";
  import { Field, FormModal, Input, Stack } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    onClose: (created?: ApiKeyCreateResponseDto) => void;
  };

  const { onClose }: Props = $props();

  let name = $state("");

  const mutation = useCreateApiKey();

  const onSubmit = () =>
    mutation.mutate({ name }, { onSuccess: (created) => onClose(created) });
</script>

<FormModal icon={modalIcon()}
  title={$t`Create An API Key`}
  size="large"
  disabled={name.trim().length === 0 || mutation.isPending}
  {onSubmit}
  onClose={() => onClose()}
>
  <Stack gap={4}>
    <Field
      label={$t`Name`}
      description={$t`What will use this key, such as a provisioning script. The key can do anything you can do in this app, except manage API keys or change the connected account.`}
    >
      <Input bind:value={name} placeholder="provisioning script" />
    </Field>
  </Stack>
</FormModal>
