import { mkdirSync, writeFileSync } from 'node:fs';
import { createRandom, digest, emails } from './oracle.mjs';

const [output = new URL('../fixtures/templates.jsonl', import.meta.url), count = '700', seed = '1'] =
  process.argv.slice(2);
const { integer, pick, chance } = createRandom(Number(seed));

const fragments = [
  'photos', 'My NAS', "O'Brien", '&', '<b>"Söns"</b>', 'ß ŉ ǰ ﬁ', '😀', '👩‍👩‍👧', '\u00a0', '\u2003', '\u3000', '\u200b', '\ufeff',
  ' ', '  ', '\t', '\n', '\r', '\r\n', '\0', '\u000b', '\f', '\u0085', '\u2028', '#', '&amp;', '&nbsp;', '<!--', '-->', 'undefined',
  'ɷ ɼ ꭋ', 'İı', 'ΑΣ', 'a'.repeat(79), 'b'.repeat(81), `${'c'.repeat(30)}undefined${'d'.repeat(70)}undefined`, 'e'.repeat(200),
  'word word word word', '日本語', 'é', 'e\u0301', '`', '$&', '{{name}}',
];
const text = () => {
  if (chance(0.03)) {
    return '';
  }
  return chance(0.4) ? pick(fragments) : Array.from({ length: 1 + integer(6) }, () => pick(fragments)).join(pick(['', ' ', ' ']));
};
const url = () =>
  chance(0.6)
    ? pick(['https://backups.futo.cloud/dashboard/billing?a=1&b=2', 'https://x.y/?a=1&b=<2>"', `https://e.com/${'p/'.repeat(60)}`])
    : pick(['', '#', '#top', 'mailto:a@b.c', 'MAILTO:a@b.c', 'mailto:', 'mailto:#x', ' https://x.y ', 'https://x.y/a b', text()]);
const number = () => pick([0, 1, 1, 2, 3, 14, 1.5, -1, 1234567, 1e21, 5e-7]);
const date = () => (chance(0.7) ? pick(['31 January 2027', '1 March 2027', '1 April 2027']) : text());
const maybe = (create) => (chance(0.3) ? null : create());
const retention = () => ({ keptUntil: date(), deletedBy: date() });
const usage = () => ({ storedData: text(), backups: number(), monthlyCost: text() });
const cause = () =>
  pick([
    () => ({ kind: 'silent', lastSeen: maybe(text) }),
    () => ({ kind: 'running', startedAt: text() }),
    () => ({ kind: 'failing', failures: number() }),
    () => ({ kind: 'cancelled' }),
    () => ({ kind: 'skipped', skips: number() }),
  ])();
const repository = () => ({ name: text(), lastSuccessfulBackup: maybe(text), cause: cause() });

const generators = {
  renderInviteEmail: () => ({ inviteCode: text(), inviteUrl: url() }),
  renderFamilyInviteEmail: () => ({ ownerName: text(), inviteUrl: url() }),
  renderTestingGroupAddedEmail: () => ({ groupName: text(), dashboardUrl: url() }),
  renderBackupStatusEmail: () => ({
    outcome: pick(['success', 'warning', 'failure']),
    recovered: chance(0.5),
    repositoryName: text(),
    connectionName: text(),
    finishedAt: text(),
    duration: text(),
    dashboardUrl: url(),
    settingsUrl: url(),
  }),
  renderBackupOverdueEmail: () => ({
    connectionName: text(),
    repositories: Array.from({ length: pick([0, 1, 1, 2, 3]) }, repository),
    dashboardUrl: url(),
    settingsUrl: url(),
  }),
  renderStorageGrantEmail: () => ({
    subject: text(),
    intro: text(),
    allowance: text(),
    terms: text(),
    expires: text(),
    familyNotice: maybe(text),
    note: text(),
    action: { href: url(), label: text() },
  }),
  renderBillingEnabledEmail: () => ({
    ...(chance(0.5) ? { exceededGigabytes: number() } : {}),
    startsAt: date(),
    started: chance(0.6),
    usage: maybe(usage),
    retention: retention(),
    billingUrl: url(),
    backupsUrl: url(),
  }),
  renderBillingReminderEmail: () => ({
    daysLeft: number(),
    startsAt: date(),
    usage: usage(),
    retention: retention(),
    billingUrl: url(),
    backupsUrl: url(),
  }),
  renderBillingPaymentEmail: () => ({
    stage: pick(['failed', 'paused']),
    pausesOn: date(),
    payment: maybe(() => ({
      amountDue: text(),
      card: maybe(text),
      reason: maybe(text),
      paymentUrl: maybe(url),
      needsAuthentication: chance(0.5),
    })),
    retention: retention(),
    billingUrl: url(),
  }),
  renderBillingCancelledEmail: () => ({
    stage: pick(['scheduled', 'ended']),
    endsAt: date(),
    accessEndsAt: maybe(date),
    stopped: chance(0.3),
    backups: number(),
    billableData: text(),
    retention: maybe(retention),
    billingUrl: url(),
  }),
};

const names = Object.keys(generators);
const lines = [];
for (let index = 0; index < Number(count); index++) {
  const name = names[index % names.length];
  const props = generators[name]();
  const { subject, htmlBody, textBody } = await emails[name](props);
  lines.push(JSON.stringify([name, props, subject, digest(htmlBody.toWellFormed()), digest(textBody.toWellFormed())]));
}
writeFileSync(output, `${lines.join('\n')}\n`);

if (process.argv.length === 2) {
  const { samples } = await import('./samples.mjs');
  mkdirSync(new URL('../fixtures/templates/', import.meta.url), { recursive: true });
  for (const [file, [name, props]] of Object.entries(samples)) {
    const { subject, htmlBody, textBody } = await emails[name](props);
    const write = (extension, body) =>
      writeFileSync(new URL(`../fixtures/templates/${file}.${extension}`, import.meta.url), body);
    write('json', `${JSON.stringify([name, props, subject])}\n`);
    write('html', htmlBody);
    write('txt', textBody);
  }
}
