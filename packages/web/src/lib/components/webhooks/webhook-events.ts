import type { WebhookEventType } from '@futo-org/backups-api-client';
import { msg } from 'svelte-i18n-lingui';

type WebhookEvent = {
  type: Exclude<WebhookEventType, 'webhook.test'>;
  title: ReturnType<typeof msg>;
  description: ReturnType<typeof msg>;
};

export const WEBHOOK_EVENTS = [
  {
    type: 'backup.failed',
    title: msg`Failed backups`,
    description: msg`Nothing new was saved.`,
  },
  {
    type: 'backup.warning',
    title: msg`Backups with warnings`,
    description: msg`Some files were skipped.`,
  },
  {
    type: 'backup.succeeded',
    title: msg`Successful backups`,
    description: msg`Every file was saved.`,
  },
  {
    type: 'backup.overdue',
    title: msg`Missed backups`,
    description: msg`No backup succeeded by the time the app's schedule expected one.`,
  },
  {
    type: 'backup.recovered',
    title: msg`Recovered backups`,
    description: msg`A backup succeeded after one was missed.`,
  },
  {
    type: 'backup.started',
    title: msg`Started backups`,
    description: msg`A backup began. Useful to measure how long backups take.`,
  },
] as const satisfies readonly WebhookEvent[];

export const DEFAULT_WEBHOOK_EVENTS: WebhookEventType[] = WEBHOOK_EVENTS.map(
  ({ type }) => type,
).filter((type) => type !== 'backup.started');
