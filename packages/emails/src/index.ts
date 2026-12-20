import { pixelBasedPreset, Renderer, toPlainText } from '@better-svelte-email/server';
import { randomBytes } from 'node:crypto';
import type { Component } from 'svelte';
import BackupOverdue from './emails/backup-overdue.svelte';
import BackupStatus from './emails/backup-status.svelte';
import BillingAuthorization from './emails/billing-authorization.svelte';
import BillingCancelled from './emails/billing-cancelled.svelte';
import BillingEnabled from './emails/billing-enabled.svelte';
import BillingPayment from './emails/billing-payment.svelte';
import BillingReminder from './emails/billing-reminder.svelte';
import FamilyInvite from './emails/family-invite.svelte';
import Invite from './emails/invite.svelte';
import MarkdownEmail from './emails/markdown.svelte';
import StorageGrant from './emails/storage-grant.svelte';
import TestingGroupAdded from './emails/testing-group-added.svelte';
import { billingReminderHeadline } from './lib/text';
import { markdownToEmailHtml } from './markdown';
import { theme } from './theme';

export interface RenderedEmail {
  subject: string;
  htmlBody: string;
  textBody: string;
}

export interface InviteEmailProps {
  inviteCode: string;
  inviteUrl: string;
}

const renderer = new Renderer({
  tailwindConfig: { presets: [pixelBasedPreset], theme },
});

const renderEmail = async (subject: string, component: Component<any>, props: Record<string, unknown>) => {
  const htmlBody = await renderer.render(component, { props });
  return { subject, htmlBody, textBody: toPlainText(htmlBody) };
};

export const renderInviteEmail = (props: InviteEmailProps): Promise<RenderedEmail> =>
  renderEmail("You're invited to FUTO Backups", Invite, { ...props });

export interface FamilyInviteEmailProps {
  ownerName: string;
  inviteUrl: string;
}

export const renderFamilyInviteEmail = (props: FamilyInviteEmailProps): Promise<RenderedEmail> =>
  renderEmail(`${props.ownerName} invited you to their FUTO Backups family`, FamilyInvite, { ...props });

export interface TestingGroupAddedEmailProps {
  groupName: string;
  dashboardUrl: string;
}

export const renderTestingGroupAddedEmail = (props: TestingGroupAddedEmailProps): Promise<RenderedEmail> =>
  renderEmail(`You're now part of ${props.groupName} on FUTO Backups`, TestingGroupAdded, { ...props });

export type BackupOutcome = 'success' | 'warning' | 'failure';

export interface BackupStatusEmailProps {
  outcome: BackupOutcome;
  recovered: boolean;
  repositoryName: string;
  connectionName: string;
  finishedAt: string;
  duration: string;
  dashboardUrl: string;
  settingsUrl: string;
}

const backupStatusSubject = ({ outcome, recovered, repositoryName }: BackupStatusEmailProps) => {
  if (outcome === 'failure') {
    return `Backup failed: ${repositoryName}`;
  }
  if (outcome === 'warning') {
    return `Backup completed with warnings: ${repositoryName}`;
  }
  return recovered ? `Backups are working again: ${repositoryName}` : `Backup completed: ${repositoryName}`;
};

export const renderBackupStatusEmail = (props: BackupStatusEmailProps): Promise<RenderedEmail> =>
  renderEmail(backupStatusSubject(props), BackupStatus, { ...props });

export type OverdueCause =
  | { kind: 'silent'; lastSeen: string | null }
  | { kind: 'running'; startedAt: string }
  | { kind: 'failing'; failures: number }
  | { kind: 'cancelled' }
  | { kind: 'skipped'; skips: number };

export interface OverdueRepository {
  name: string;
  lastSuccessfulBackup: string | null;
  cause: OverdueCause;
}

export interface BackupOverdueEmailProps {
  connectionName: string;
  repositories: OverdueRepository[];
  dashboardUrl: string;
  settingsUrl: string;
}

const backupOverdueSubject = ({ connectionName, repositories }: BackupOverdueEmailProps) =>
  repositories.length === 1 ? `Missed backup: ${repositories[0]!.name}` : `Missed backups on ${connectionName}`;

export const renderBackupOverdueEmail = (props: BackupOverdueEmailProps): Promise<RenderedEmail> =>
  renderEmail(backupOverdueSubject(props), BackupOverdue, { ...props });

export interface StorageGrantEmailProps {
  subject: string;
  intro: string;
  allowance: string;
  terms: string;
  expires: string;
  familyNotice: string | null;
  note: string;
  action: { href: string; label: string };
}

export const renderStorageGrantEmail = (props: StorageGrantEmailProps): Promise<RenderedEmail> =>
  renderEmail(props.subject, StorageGrant, { ...props });

export interface BillingAuthorizationEmailProps {
  acceptedAt: string;
  termsVersion: string;
  disclosure: string;
  authorizationText: string;
  billingUrl: string;
}

export const renderBillingAuthorizationEmail = (props: BillingAuthorizationEmailProps): Promise<RenderedEmail> =>
  renderEmail('Your FUTO Backups payment authorization', BillingAuthorization, { ...props });

export interface BillingRetention {
  keptUntil: string;
  deletedBy: string;
}

export interface BillingUsage {
  storedData: string;
  backups: number;
  monthlyCost: string;
}

export interface BillingEnabledEmailProps {
  exceededGigabytes?: number;
  startsAt: string;
  started: boolean;
  usage: BillingUsage | null;
  retention: BillingRetention;
  billingUrl: string;
  backupsUrl: string;
}

const billingEnabledSubject = ({ started, usage, startsAt, exceededGigabytes }: BillingEnabledEmailProps) => {
  if (exceededGigabytes) {
    return 'Your backups have stopped because you exceeded your free storage allowance';
  }
  if (!started) {
    return `FUTO Backups billing starts on ${startsAt}`;
  }
  return usage
    ? 'Action needed: your backups have stopped and your data is at risk'
    : 'Billing is now on for your FUTO Backups account';
};

export const renderBillingEnabledEmail = (props: BillingEnabledEmailProps): Promise<RenderedEmail> =>
  renderEmail(billingEnabledSubject(props), BillingEnabled, { ...props });

export interface BillingReminderEmailProps {
  daysLeft: number;
  startsAt: string;
  usage: BillingUsage;
  retention: BillingRetention;
  billingUrl: string;
  backupsUrl: string;
}

export const renderBillingReminderEmail = (props: BillingReminderEmailProps): Promise<RenderedEmail> =>
  renderEmail(billingReminderHeadline(props.daysLeft, props.startsAt), BillingReminder, { ...props });

export type BillingPaymentStage = 'failed' | 'paused';

export interface BillingPaymentDetails {
  amountDue: string;
  card: string | null;
  reason: string | null;
  paymentUrl: string | null;
  needsAuthentication: boolean;
}

export interface BillingPaymentEmailProps {
  stage: BillingPaymentStage;
  pausesOn: string;
  payment: BillingPaymentDetails | null;
  retention: BillingRetention;
  billingUrl: string;
}

export const renderBillingPaymentEmail = (props: BillingPaymentEmailProps): Promise<RenderedEmail> =>
  renderEmail(
    props.stage === 'failed'
      ? 'Action needed: your FUTO Backups payment failed'
      : 'Your FUTO Backups are paused: payment needed',
    BillingPayment,
    { ...props },
  );

export type BillingCancellationStage = 'scheduled' | 'ended';

export interface BillingCancelledEmailProps {
  stage: BillingCancellationStage;
  endsAt: string;
  accessEndsAt: string | null;
  stopped: boolean;
  backups: number;
  billableData: string;
  retention: BillingRetention | null;
  billingUrl: string;
}

export const renderBillingCancelledEmail = (props: BillingCancelledEmailProps): Promise<RenderedEmail> =>
  renderEmail(
    props.stage === 'scheduled'
      ? 'You cancelled your FUTO Backups subscription'
      : 'Your FUTO Backups subscription has ended',
    BillingCancelled,
    { ...props },
  );

export const EMAIL_VARIABLES = ['name', 'email', 'inviteCode', 'inviteUrl'] as const;

export interface EmailVariables {
  name: string;
  email: string;
  inviteCode?: string;
  inviteUrl?: string;
  unsubscribeUrl?: string;
}

export interface MarkdownEmailInput {
  subject: string;
  markdown: string;
  preview?: string;
  marketing?: { postalAddress?: string };
}

export type MarkdownEmailTemplate = (variables: EmailVariables) => RenderedEmail;

const VARIABLE = /\{\{\s*(name|email|inviteCode|inviteUrl)\s*(?:\|([^}]*))?\}\}/g;
const INVITE_VARIABLE = /\{\{\s*(?:inviteCode|inviteUrl)\s*(?:\|[^}]*)?\}\}/;
const URL_VARIABLES = new Set<SlotVariable>(['inviteUrl']);

export const usesInviteVariables = ({ subject, markdown, preview }: MarkdownEmailInput): boolean =>
  [subject, markdown, preview ?? ''].some((source) => INVITE_VARIABLE.test(source));

const escapeHtml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

interface Slot {
  variable: SlotVariable;
  fallback: string;
}

const resolveSlot = (slot: Slot, variables: EmailVariables) => variables[slot.variable] || slot.fallback;

type SlotVariable = (typeof EMAIL_VARIABLES)[number];

export const fillEmailVariables = (template: string, variables: EmailVariables): string =>
  template.replaceAll(VARIABLE, (_, variable: SlotVariable, fallback?: string) =>
    resolveSlot({ variable, fallback: fallback?.trim() ?? '' }, variables),
  );

const unusedNamespace = (sources: string[]) => {
  const haystack = sources.join('\n').toLowerCase();
  for (;;) {
    const namespace = `yv${randomBytes(6).toString('hex')}`;
    if (!haystack.includes(namespace)) {
      return namespace;
    }
  }
};

/**
 * Renders once and personalises per recipient: variables become alphanumeric slot tokens
 * (under a namespace absent from the input) that survive markdown, URL encoding, the
 * Tailwind inliner and plain-text upper-casing, so a broadcast to thousands of users
 * costs one Svelte render. Slots inside link and image URLs are marked separately so
 * their values are URI-encoded rather than only HTML-escaped.
 */
export const compileMarkdownEmail = async ({
  subject,
  markdown,
  preview,
  marketing,
}: MarkdownEmailInput): Promise<MarkdownEmailTemplate> => {
  const namespace = unusedNamespace([subject, markdown, preview ?? '']);
  const slots: Slot[] = [];
  const toSlots = (source: string) =>
    source.replaceAll(VARIABLE, (_, variable: SlotVariable, fallback?: string) => {
      slots.push({ variable, fallback: fallback?.trim() ?? '' });
      return `${namespace}t${slots.length - 1}x`;
    });
  const wholeSlot = new RegExp(String.raw`^${namespace}t(\d+)x$`);
  const markUrlSlots = (href: string) => {
    const whole = wholeSlot.exec(href);
    if (whole && URL_VARIABLES.has(slots[Number(whole[1])]!.variable)) {
      return `https://${namespace}r${whole[1]}x`;
    }
    return href.replaceAll(new RegExp(String.raw`${namespace}t(\d+)x`, 'g'), `${namespace}u$1x`);
  };
  const rawUrlPattern = new RegExp(String.raw`https://${namespace}r(\d+)x`, 'gi');
  const slotPattern = new RegExp(String.raw`${namespace}(?:([tu])(\d+)|unsub)x`, 'gi');

  const htmlBody = await renderer.render(MarkdownEmail, {
    props: {
      preview: toSlots(preview || subject),
      html: markdownToEmailHtml(toSlots(markdown), markUrlSlots),
      ...(marketing ? { unsubscribeUrl: `${namespace}unsubx`, postalAddress: marketing.postalAddress } : {}),
    },
  });
  const textBody = toPlainText(htmlBody);

  return (variables) => {
    const fill = (source: string, encodeText: (value: string) => string) =>
      source
        .replaceAll(rawUrlPattern, (_, index: string) =>
          encodeText(resolveSlot(slots[Number(index)]!, variables) || '#'),
        )
        .replaceAll(slotPattern, (_, context: string | undefined, index: string | undefined) => {
          if (context === undefined) {
            return encodeText(variables.unsubscribeUrl ?? '');
          }
          const value = resolveSlot(slots[Number(index)]!, variables);
          return context.toLowerCase() === 'u' ? encodeText(encodeURIComponent(value)) : encodeText(value);
        });
    return {
      subject: fillEmailVariables(subject, variables),
      htmlBody: fill(htmlBody, escapeHtml),
      textBody: fill(textBody, (value) => value),
    };
  };
};
