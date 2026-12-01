<script lang="ts">
  import type { EmailCategory } from '$lib/api/fetch-client';
  import { Icon, Text } from '@immich/ui';
  import { mdiBullhornOutline, mdiShieldAccountOutline } from '@mdi/js';

  type Props = { value: EmailCategory | null };

  let { value = $bindable() }: Props = $props();

  const options: Array<{ value: EmailCategory; title: string; icon: string; description: string }> = [
    {
      value: 'transactional',
      title: 'Transactional',
      icon: mdiShieldAccountOutline,
      description:
        'Account and service notices people need: security, outages, terms changes, data notices. ' +
        'Goes to everyone selected, with no unsubscribe link.',
    },
    {
      value: 'marketing',
      title: 'Marketing',
      icon: mdiBullhornOutline,
      description:
        'News, announcements and product updates. Skips anyone who unsubscribed, complained or bounced, ' +
        'and adds an unsubscribe link and one-click unsubscribe headers.',
    },
  ];
</script>

<fieldset class="grid gap-3 sm:grid-cols-2">
  <legend class="sr-only">Email category</legend>
  {#each options as option (option.value)}
    <label
      class="flex cursor-pointer flex-col gap-1 rounded-xl border p-4 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary {value ===
      option.value
        ? 'border-primary bg-primary/10'
        : 'border-gray-300 hover:bg-subtle dark:border-gray-700'}"
    >
      <span class="flex items-center gap-2">
        <input type="radio" name="email-category" value={option.value} bind:group={value} class="accent-primary" />
        <Icon icon={option.icon} size="1.25rem" />
        <Text fontWeight="semi-bold">{option.title}</Text>
      </span>
      <Text size="small" color="muted">{option.description}</Text>
    </label>
  {/each}
</fieldset>
