<script lang="ts">
  import { modalIcon } from "$lib/host";
  import { useCreateS3Backend } from "$lib/services/backend.service";
  import { Field, FormModal, HelperText, Input, PasswordInput, Stack, Switch } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";

  type Props = {
    onClose: () => void;
    onCreate?: (backendId: string) => void;
  };

  let { onClose, onCreate }: Props = $props();

  let endpoint = $state("");
  let region = $state("");
  let bucket = $state("");
  let prefix = $state("");
  let accessKeyId = $state("");
  let secretAccessKey = $state("");
  let insecureTls = $state(false);

  const mutation = useCreateS3Backend();

  const complete = $derived(
    [endpoint, bucket, accessKeyId].every((value) => value.trim().length > 0) &&
      secretAccessKey.length > 0,
  );

  const plainHttp = $derived(/^http:\/\//i.test(endpoint.trim()));

  const onSubmit = () =>
    mutation.mutate(
      {
        endpoint,
        region,
        bucket,
        prefix,
        accessKeyId,
        secretAccessKey,
        insecureTls: insecureTls && !plainHttp,
      },
      {
        onSuccess: ({ backend }) => {
          onCreate?.(backend.id);
          onClose();
        },
      },
    );
</script>

<FormModal
  icon={modalIcon()}
  size="medium"
  title={$t`Add S3 storage`}
  submitText={mutation.isPending ? $t`Checking…` : $t`Add`}
  disabled={!complete || mutation.isPending}
  {onSubmit}
  {onClose}
>
  <Stack gap={4}>
    <Field
      label={$t`Endpoint`}
      description={$t`The address of your S3-compatible service, such as https://s3.us-west-004.backblazeb2.com.`}
      required
    >
      <Input bind:value={endpoint} type="url" placeholder="https://" autocomplete="off" />
      {#if plainHttp}
        <HelperText color="warning"
          >{$t`This address is not encrypted. Your backups stay encrypted, but anyone on the network can see and block the traffic.`}</HelperText
        >
      {/if}
    </Field>
    {#if !plainHttp}
      <Field
        label={$t`Don't verify the certificate`}
        description={$t`Only for storage with a self-signed certificate. Anyone on the network could intercept the connection.`}
      >
        <Switch bind:checked={insecureTls} />
      </Field>
    {/if}
    <Field
      label={$t`Region`}
      description={$t`Leave empty for us-east-1.`}
    >
      <Input bind:value={region} placeholder="us-east-1" autocomplete="off" />
    </Field>
    <Field label={$t`Bucket`} required>
      <Input bind:value={bucket} autocomplete="off" />
    </Field>
    <Field
      label={$t`Folder in bucket`}
      description={$t`Optional. Backups are stored under this folder.`}
    >
      <Input bind:value={prefix} placeholder="futo-backups" autocomplete="off" />
    </Field>
    <Field label={$t`Access key ID`} required>
      <Input bind:value={accessKeyId} autocomplete="off" />
    </Field>
    <Field label={$t`Secret access key`} required>
      <PasswordInput bind:value={secretAccessKey} autocomplete="off" />
    </Field>
  </Stack>
</FormModal>
