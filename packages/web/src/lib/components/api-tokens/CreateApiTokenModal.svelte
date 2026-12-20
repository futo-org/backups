<script lang="ts">
  import { handleError } from "$lib/utils/handle-error";
  import {
    createApiToken,
    type ApiTokenCreateResponseDto,
  } from "@futo-org/backups-api-client";
  import {
    Alert,
    Field,
    FormModal,
    Input,
    Label,
    Select,
    Stack,
    Text,
    type SelectOption,
  } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";
  import {
    API_TOKEN_RESOURCES,
    expiryDate,
    toScopes,
    type ApiTokenAccess,
    type ApiTokenExpiry,
    type ApiTokenResource,
  } from "./api-token-scopes";

  type Props = {
    onClose: (created?: ApiTokenCreateResponseDto) => void;
  };

  const { onClose }: Props = $props();

  let name = $state("");
  let expiry = $state<ApiTokenExpiry>("30");
  let customDate = $state("");
  let access = $state<Partial<Record<ApiTokenResource, ApiTokenAccess>>>({});
  let busy = $state(false);

  const trimmed = $derived(name.trim());
  const scopes = $derived(toScopes(access));
  const expiresAt = $derived(expiryDate(expiry, customDate));

  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

  const expiryOptions: SelectOption<ApiTokenExpiry>[] = $derived([
    { value: "7", label: $t`7 days` },
    { value: "30", label: $t`30 days` },
    { value: "90", label: $t`90 days` },
    { value: "365", label: $t`1 year` },
    { value: "custom", label: $t`Custom date` },
    { value: "never", label: $t`No expiration` },
  ]);

  const levelOptions = (
    levels: readonly Exclude<ApiTokenAccess, "none">[],
  ): SelectOption<ApiTokenAccess>[] => [
    { value: "none", label: $t`No access` },
    ...levels.map((level) => ({
      value: level,
      label:
        level === "read"
          ? $t`Read`
          : levels.includes("read")
            ? $t`Read and write`
            : $t`Write`,
    })),
  ];

  const onSubmit = async () => {
    if (expiresAt === undefined) {
      return;
    }
    busy = true;
    try {
      const created = await createApiToken({
        name: trimmed,
        scopes,
        expiresAt: expiresAt?.toISOString() ?? null,
      });
      onClose(created);
    } catch (error) {
      handleError(error, $t`Unable to create the API token.`);
    } finally {
      busy = false;
    }
  };
</script>

<FormModal
  title={$t`Create API token`}
  size="large"
  submitText={$t`Create`}
  disabled={trimmed.length === 0 ||
    trimmed.length > 100 ||
    scopes.length === 0 ||
    expiresAt === undefined ||
    busy}
  {onSubmit}
  onClose={() => {
    if (!busy) {
      onClose();
    }
  }}
>
  <Stack gap={6}>
    <Field
      label={$t`Name`}
      description={$t`What will use this token, such as a monitoring script.`}
    >
      <Input
        bind:value={name}
        maxlength={100}
        placeholder={$t`monitoring script`}
      />
    </Field>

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

    <Stack gap={3}>
      <Stack gap={1}>
        <Label label={$t`Access`} />
        <Text color="muted" size="small"
          >{$t`Grant only what the tool needs. API tokens can never manage sessions, API tokens or payments.`}</Text
        >
      </Stack>
      {#each API_TOKEN_RESOURCES as { resource, levels, title, description } (resource)}
        <div
          class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
        >
          <div class="min-w-0 flex-1">
            <Label label={$t(title)} size="small" />
            <Text color="muted" size="small">{$t(description)}</Text>
          </div>
          <div class="sm:w-48 sm:shrink-0">
            <Select
              options={levelOptions(levels)}
              value={access[resource] ?? "none"}
              placeholder={$t(title)}
              onChange={(level: ApiTokenAccess) => (access[resource] = level)}
            />
          </div>
        </div>
      {/each}
    </Stack>
  </Stack>
</FormModal>
