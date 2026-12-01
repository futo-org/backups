<script lang="ts">
  import { linkUserDiscord, type UserDiscordLinkDto } from '$lib/api/fetch-client';
  import { handleError } from '$lib/utils/handle-error';
  import { Field, FormModal, Input } from '@immich/ui';
  import { mdiLinkVariant } from '@mdi/js';
  import { untrack } from 'svelte';

  type Props = {
    userId: string;
    link: UserDiscordLinkDto | null;
    onClose: (link?: UserDiscordLinkDto) => void;
  };

  const { userId, link, onClose }: Props = $props();

  let discordUserId = $state(untrack(() => link?.discordUserId ?? ''));
  let discordUsername = $state(untrack(() => link?.discordUsername ?? ''));

  const onSubmit = async () => {
    try {
      const username = discordUsername.trim();
      const result = await linkUserDiscord(userId, {
        discordUserId: discordUserId.trim(),
        ...(username && { discordUsername: username }),
      });
      onClose(result);
    } catch (error) {
      handleError(error, 'Failed to link the Discord account');
    }
  };
</script>

<FormModal
  title="Link Discord account"
  icon={mdiLinkVariant}
  submitText="Link"
  disabled={!discordUserId.trim()}
  {onClose}
  {onSubmit}
>
  <div class="flex flex-col gap-4">
    <Field label="Discord user ID" required description="The numeric snowflake ID, not the username.">
      <Input bind:value={discordUserId} inputmode="numeric" placeholder="123456789012345678" />
    </Field>
    <Field label="Discord username">
      <Input bind:value={discordUsername} />
    </Field>
  </div>
</FormModal>
