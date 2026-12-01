<script lang="ts">
  import type { EmailCategory } from '$lib/api/fetch-client';
  import { describeAudience, type Audience } from '$lib/email/audience';
  import CategoryBadge from '$lib/email/CategoryBadge.svelte';
  import { formatNumber } from '$lib/utils/format';
  import { Alert, Field, FormModal, HelperText, Input, Switch, Text } from '@immich/ui';
  import { mdiCalendarClockOutline, mdiSend } from '@mdi/js';

  type Props = {
    subject: string;
    audience: Audience;
    category: EmailCategory;
    count: number;
    onClose: (result?: { scheduledAt?: string }) => void;
  };

  const { subject, audience, category, count, onClose }: Props = $props();

  const pad = (value: number) => String(value).padStart(2, '0');
  const toLocalInput = (date: Date) =>
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;

  const inAnHour = new Date(Date.now() + 60 * 60 * 1000);
  inAnHour.setMinutes(0, 0, 0);

  let later = $state(false);
  let when = $state(toLocalInput(inAnHour));
  let typed = $state('');

  const requireTyping = $derived(count >= 50);
  const scheduledAt = $derived(later && when ? new Date(when) : null);
  const scheduleInvalid = $derived(later && (!scheduledAt || scheduledAt.getTime() <= Date.now()));
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
</script>

<FormModal
  title="{later ? 'Schedule' : 'Send'} to {formatNumber(count)} recipient{count === 1 ? '' : 's'}?"
  icon={later ? mdiCalendarClockOutline : mdiSend}
  submitText={later ? 'Schedule' : 'Send now'}
  submitColor={later ? 'primary' : 'danger'}
  disabled={scheduleInvalid || (requireTyping && typed.trim() !== String(count))}
  {onClose}
  onSubmit={() => onClose(scheduledAt ? { scheduledAt: scheduledAt.toISOString() } : {})}
>
  <div class="flex flex-col gap-4">
    <div>
      <Text size="small" color="muted">Subject</Text>
      <Text fontWeight="semi-bold">{subject}</Text>
    </div>
    <div class="flex flex-col gap-1">
      <Text size="small" color="muted">Category</Text>
      <div><CategoryBadge {category} /></div>
      {#if category === 'marketing'}
        <HelperText>Unsubscribed addresses are skipped; every email carries an unsubscribe link.</HelperText>
      {/if}
    </div>
    <div>
      <Text size="small" color="muted">Audience</Text>
      <ul class="list-disc pl-5 text-sm">
        {#each describeAudience(audience) as line (line)}
          <li>{line}</li>
        {/each}
      </ul>
    </div>

    <Field label="Schedule for later">
      <Switch bind:checked={later} />
    </Field>
    {#if later}
      <Field label="Send at" description="Your local time ({timezone}). Recipients are fixed now.">
        <Input type="datetime-local" bind:value={when} />
      </Field>
      {#if scheduleInvalid}
        <Alert color="warning" size="small">Pick a time in the future.</Alert>
      {/if}
    {:else}
      <Alert color="warning" size="small">Emails go out immediately and cannot be recalled.</Alert>
    {/if}

    {#if requireTyping}
      <Field label="Type {count} to confirm">
        <Input bind:value={typed} inputmode="numeric" />
      </Field>
    {/if}
  </div>
</FormModal>
