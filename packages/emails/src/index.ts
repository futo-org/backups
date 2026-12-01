import { pixelBasedPreset, Renderer, toPlainText } from '@better-svelte-email/server';
import type { Component } from 'svelte';
import Invite from './emails/invite.svelte';
import MarkdownEmail from './emails/markdown.svelte';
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

export const EMAIL_VARIABLES = ['name', 'email'] as const;

export type EmailVariables = Record<(typeof EMAIL_VARIABLES)[number], string>;

export interface MarkdownEmailInput {
  subject: string;
  markdown: string;
  preview?: string;
}

export type MarkdownEmailTemplate = (variables: EmailVariables) => RenderedEmail;

const VARIABLE = /\{\{\s*(name|email)\s*(?:\|([^}]*))?\}\}/g;
const SLOT = /YVAR(\d+)YEND/g;

const escapeHtml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

interface Slot {
  variable: keyof EmailVariables;
  fallback: string;
}

const resolveSlot = (slot: Slot, variables: EmailVariables) => variables[slot.variable] || slot.fallback;

export const fillEmailVariables = (template: string, variables: EmailVariables): string =>
  template.replaceAll(VARIABLE, (_, variable: keyof EmailVariables, fallback?: string) =>
    resolveSlot({ variable, fallback: fallback?.trim() ?? '' }, variables),
  );

/**
 * Renders once and personalises per recipient: variables become inert alphanumeric
 * slots that survive markdown, URL encoding and the Tailwind inliner, so a broadcast
 * to thousands of users costs one Svelte render instead of one per recipient.
 */
export const compileMarkdownEmail = async ({
  subject,
  markdown,
  preview,
}: MarkdownEmailInput): Promise<MarkdownEmailTemplate> => {
  const slots: Slot[] = [];
  const toSlots = (source: string) =>
    source.replaceAll(VARIABLE, (_, variable: keyof EmailVariables, fallback?: string) => {
      slots.push({ variable, fallback: fallback?.trim() ?? '' });
      return `YVAR${slots.length - 1}YEND`;
    });

  const htmlBody = await renderer.render(MarkdownEmail, {
    props: { preview: toSlots(preview || subject), html: markdownToEmailHtml(toSlots(markdown)) },
  });
  const textBody = toPlainText(htmlBody);

  return (variables) => {
    const fill = (source: string, encode: (value: string) => string) =>
      source.replaceAll(SLOT, (_, index: string) => encode(resolveSlot(slots[Number(index)]!, variables)));
    return {
      subject: fillEmailVariables(subject, variables),
      htmlBody: fill(htmlBody, escapeHtml),
      textBody: fill(textBody, (value) => value),
    };
  };
};
