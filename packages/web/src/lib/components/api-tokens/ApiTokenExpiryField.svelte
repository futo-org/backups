<script lang="ts">
  import {
    Alert,
    Field,
    Input,
    Select,
    Stack,
    type SelectOption,
  } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";
  import type { ApiTokenExpiry } from "./api-token-scopes";

  type Props = {
    expiry: ApiTokenExpiry;
    customDate: string;
  };

  let { expiry = $bindable(), customDate = $bindable() }: Props = $props();

  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

  const expiryOptions: SelectOption<ApiTokenExpiry>[] = $derived([
    { value: "7", label: $t`7 days` },
    { value: "30", label: $t`30 days` },
    { value: "90", label: $t`90 days` },
    { value: "365", label: $t`1 year` },
    { value: "custom", label: $t`Custom date` },
    { value: "never", label: $t`No expiration` },
  ]);
</script>

<Stack gap={2}>
  <Field label={$t`Expiration`}>
    <Select
      options={expiryOptions}
      value={expiry}
      onChange={(value: ApiTokenExpiry) => (expiry = value)}
    />
  </Field>
  {#if expiry === "custom"}
    <Field
      label={$t`Expires on`}
      description={$t`At the end of that day, in UTC.`}
    >
      <Input type="date" bind:value={customDate} min={tomorrow} />
    </Field>
  {:else if expiry === "never"}
    <Alert
      color="warning"
      size="small"
      title={$t`This token works until you revoke it. Prefer an expiration date for anything that does not run for good.`}
    />
  {/if}
</Stack>
