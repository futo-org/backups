<script lang="ts">
  import { updateRepository, type RepositoryAdminDto, type RepositoryUpdateRequestDto } from '$lib/api/fetch-client';
  import { handleError } from '$lib/utils/handle-error';
  import { Alert, Field, FormModal, Input, Switch } from '@immich/ui';
  import { mdiPencilOutline } from '@mdi/js';
  import { untrack } from 'svelte';

  type Props = {
    repository: RepositoryAdminDto;
    onClose: (repository?: RepositoryAdminDto) => void;
  };

  const { repository, onClose }: Props = $props();

  let name = $state(untrack(() => repository.name));
  let worm = $state(untrack(() => repository.worm));

  const changes = $derived.by(() => {
    const dto: RepositoryUpdateRequestDto = {};
    if (name.trim() !== repository.name) {
      dto.name = name.trim();
    }
    if (worm !== repository.worm) {
      dto.worm = worm;
    }
    return dto;
  });

  const onSubmit = async () => {
    try {
      const { repository: updated } = await updateRepository(repository.id, changes);
      onClose(updated);
    } catch (error) {
      handleError(error, 'Failed to update the repository');
    }
  };
</script>

<FormModal
  title="Edit repository"
  icon={mdiPencilOutline}
  submitText="Save"
  disabled={!name.trim() || Object.keys(changes).length === 0}
  {onClose}
  {onSubmit}
>
  <div class="flex flex-col gap-4">
    <Field label="Name" required>
      <Input bind:value={name} />
    </Field>
    <Field
      label="WORM"
      description="Write once, read many: restic URLs minted for it cannot overwrite or delete data (except locks)."
    >
      <Switch bind:checked={worm} />
    </Field>
    {#if worm !== repository.worm}
      <Alert color="warning" size="small">
        WORM is baked into each restic token when it is minted. Tokens and URLs issued before this change keep their old
        mode until they expire; mint a new URL to pick it up.
        {#if !worm}
          Turning WORM off lets holders of new tokens delete and overwrite backup data.
        {/if}
      </Alert>
    {/if}
  </div>
</FormModal>
