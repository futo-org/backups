<script lang="ts">
  import {
    cancelBatch,
    type DiscordInviteBatchCancelResponseDto,
    type DiscordInviteBatchDto,
  } from '$lib/api/fetch-client';
  import { formatNumber } from '$lib/utils/format';
  import { handleError } from '$lib/utils/handle-error';
  import { Checkbox, Field, FormModal, Text } from '@immich/ui';
  import { mdiCancel } from '@mdi/js';
  import { untrack } from 'svelte';

  type Props = {
    batch: DiscordInviteBatchDto;
    onClose: (result?: DiscordInviteBatchCancelResponseDto) => void;
  };

  const { batch, onClose }: Props = $props();

  const alreadyCancelled = $derived(batch.cancelledAt !== null);

  let revokeUnused = $state(untrack(() => batch.cancelledAt !== null));

  const unused = $derived(Math.max(batch.claimed - batch.used, 0));

  const onSubmit = async () => {
    try {
      onClose(
        await cancelBatch(batch.id, {
          revokeUnused: revokeUnused ? 'true' : 'false',
        }),
      );
    } catch (error) {
      handleError(error, 'Failed to cancel the batch');
    }
  };
</script>

<FormModal
  title={alreadyCancelled ? 'Revoke unused claims' : 'Cancel invite batch'}
  icon={mdiCancel}
  submitText={alreadyCancelled ? 'Revoke' : 'Cancel batch'}
  disabled={alreadyCancelled && !revokeUnused}
  submitColor="danger"
  cancelText="Keep"
  {onClose}
  {onSubmit}
>
  <div class="flex flex-col gap-4">
    <Text>
      {#if alreadyCancelled}
        This batch is already cancelled. You can still revoke the claims nobody has redeemed yet.
      {:else}
        Nobody can claim from this drop anymore, and the bot closes its Discord message. People who already claimed keep
        their invite unless you revoke unused claims below.
      {/if}
    </Text>
    <Field
      label="Revoke unused claims"
      description="Also delete the {formatNumber(unused)} claim{unused === 1
        ? ''
        : 's'} that have not been redeemed yet, so those invites stop working. Redeemed claims are never touched."
    >
      <Checkbox bind:checked={revokeUnused} />
    </Field>
  </div>
</FormModal>
