<script lang="ts">
  import { handleError } from "$lib/utils/handle-error";
  import {
    rotateApiToken,
    type ApiTokenCreateResponseDto,
    type ApiTokenDto,
  } from "@futo-org/backups-api-client";
  import { Alert, FormModal, Stack } from "@immich/ui";
  import { t } from "svelte-i18n-lingui";
  import ApiTokenExpiryField from "./ApiTokenExpiryField.svelte";
  import { expiryDate, type ApiTokenExpiry } from "./api-token-scopes";

  type Props = {
    token: ApiTokenDto;
    onClose: (rotated?: ApiTokenCreateResponseDto) => void;
  };

  const { token, onClose }: Props = $props();

  let expiry = $state<ApiTokenExpiry>("30");
  let customDate = $state("");
  let busy = $state(false);

  const expiresAt = $derived(expiryDate(expiry, customDate));

  const onSubmit = async () => {
    if (expiresAt === undefined) {
      return;
    }
    busy = true;
    try {
      onClose(
        await rotateApiToken(token.id, {
          expiresAt: expiresAt?.toISOString() ?? null,
        }),
      );
    } catch (error) {
      handleError(error, $t`Unable to regenerate this API token.`);
    } finally {
      busy = false;
    }
  };
</script>

<FormModal
  title={$t({ message: 'Regenerate "{name}"', values: { name: token.name } })}
  size="medium"
  submitText={$t`Regenerate`}
  disabled={expiresAt === undefined || busy}
  {onSubmit}
  onClose={() => {
    if (!busy) {
      onClose();
    }
  }}
>
  <Stack gap={6}>
    <Alert
      color="warning"
      size="small"
      title={$t`The current token stops working right away. Anything using it needs the new one, which keeps the same name and access.`}
    />
    <ApiTokenExpiryField bind:expiry bind:customDate />
  </Stack>
</FormModal>
