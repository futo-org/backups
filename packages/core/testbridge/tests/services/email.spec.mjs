import { EmailService as Original } from '@oracle/services/email.service.ts';
import { inspect } from 'node:util';
import { env } from 'src/env.js';
import { EmailService } from 'src/services/email.service.js';
import { stopDate } from '../../js/clock.mjs';
import { authOf, compareServices, DATES, EMAILS, IDS, logger, NUMBERS, TEXTS, unreliable } from './harness.mjs';

const NOW = Date.UTC(2026, 1, 28, 23, 59, 59, 999);
const YEAR = 366 * 24 * 60 * 60 * 1000;
const FLAGS = ['connection-restic', 'families', 'billing', 'bit-units'];
const SUBJECTS = ['News', 'Hi {{name|you}} & co', '{{ inviteCode }}', '  ', '', 'Ünï "quoted" <b>'];
const MARKDOWN = [
  'Hello **{{name|there}}**, this went to {{email}}.',
  '# Join\n\n[Accept]({{inviteUrl}}) with `{{inviteCode}}`',
  'Plain & <script>alert(1)</script>\n\n- a\n- b\n\n![x](https://futo.org/x.png)',
  ' \n\t',
  '',
];

// Work left running writes to the log in no fixed order relative to the method that started it. Its own order is
// compared by `dispatch`, which waits for it.
const STARTS_WORK = new Set(['createCampaign', 'sendDraft', 'retryCampaign', 'runDueCampaigns']);
const BACKGROUND = /^email\.|^logger\.|^campaigns\.(get|renew|nextBatch|recordOutcomes|complete|release) /;

// Svelte writes a hash of the content before it, and the original puts random tokens into that content. The hash
// before the doctype is one of the styles.
const withoutHash = (seen) => {
  if (Array.isArray(seen)) {
    return seen.map((item) => withoutHash(item));
  }
  if (seen?.constructor === Object) {
    return Object.fromEntries(Object.entries(seen).map(([key, item]) => [key, withoutHash(item)]));
  }
  return typeof seen === 'string' ? seen.replace(/(<!DOCTYPE .*?<!--)[0-9a-z]{1,7}(?=-->)/s, '$1hash') : seen;
};

const byOrigin = (log) => {
  const foreground = [];
  const all = [];
  for (const [index, entry] of log.entries()) {
    if (typeof entry !== 'string') {
      continue;
    }
    const call = [entry, ...(Array.isArray(log[index + 1]) ? [log[index + 1]] : [])];
    all.push(inspect(call, { depth: Infinity, maxStringLength: Infinity, maxArrayLength: Infinity, sorted: true }));
    if (!BACKGROUND.test(entry)) {
      foreground.push(call);
    }
  }
  return { foreground, all: all.toSorted() };
};

const lower = (email) => email.toLowerCase();

const suppression = (pick) => ({
  id: pick(IDS),
  email: pick(EMAILS),
  reason: pick(['unsubscribed', 'complained', 'bounced']),
  source: pick(TEXTS),
  detail: pick([null, ...TEXTS]),
  createdAt: pick(DATES),
});

const scenario = (random, method) => {
  const { pick, list, next, partial } = random;
  const usually = (value, others) => (next() < 0.85 ? value : pick(others));
  const category = pick(['transactional', 'marketing']);
  const member = () => ({ email: pick(EMAILS), name: pick(TEXTS), userId: pick([null, 'u1', 'u2']) });
  const isEmpty = next() < 0.1;
  const some = (limit, make) => list(isEmpty ? 0 : limit, make);
  const groups = {
    allUsers: some(5, member),
    usersByIds: some(2, member),
    usersByEmails: some(2, member),
    usersWithConnectionTypes: some(2, member),
    allowlistPending: some(3, () => ({ ...member(), userId: null, name: '' })),
  };
  const flagged = Object.fromEntries([...FLAGS, 'nope'].map((flag) => [flag, some(2, member)]));
  const audience = {
    allUsers: next() < 0.5,
    includeDisabled: next() < 0.5,
    userIds: list(2, () => pick(IDS)),
    emails: some(3, () => pick([...EMAILS, 'new@example.com', 'Zoë@example.com', 'zoe@example.com', '_a@b.c'])),
    featureFlags: list(2, () => (next() < 0.95 ? pick(FLAGS) : 'nope')),
    connectionTypes: list(2, () => pick(['immich', 'restic'])),
    allowlistPending: next() < 0.4,
  };
  const suppressed = new Set(next() < 0.4 ? list(2, () => lower(pick(EMAILS))) : []);
  const isInvited = next() < 0.6;
  const inviteCode = (email) => (isInvited ? `CODE&${email.length}` : email.length % 2 === 0 ? '' : undefined);
  const selected = [
    ...(audience.allUsers ? groups.allUsers : []),
    ...groups.usersByIds,
    ...groups.usersByEmails,
    ...audience.featureFlags.flatMap((flag) => flagged[flag]),
    ...(audience.connectionTypes.length > 0 ? groups.usersWithConnectionTypes : []),
    ...(audience.allowlistPending ? groups.allowlistPending : []),
    ...audience.emails.map((email) => ({ email })),
  ].map(({ email }) => lower(email));
  const expectedRecipientCount = usually(
    new Set(selected.filter((email) => !suppressed.has(email))).size,
    [1, 99, 0.5],
  );

  const content = {
    subject: pick(SUBJECTS),
    markdown: pick(MARKDOWN),
    ...partial({ preview: pick(['Soon', '', undefined, '{{inviteCode|none}}']) }, 0.4),
  };
  const stages = {
    sendDraft: usually('draft', ['scheduled', 'dispatched']),
    dispatch: usually('dispatched', ['draft', 'scheduled']),
    retryCampaign: usually('dispatched', ['draft', 'scheduled']),
  };
  const row = (id = pick(IDS)) => ({
    id,
    stage: stages[method] ?? pick(['draft', 'scheduled', 'dispatched']),
    category: usually(category, [null]),
    subject: usually(content.subject, SUBJECTS),
    markdown: content.markdown,
    preview: content.preview ?? null,
    audience,
    createdBy: pick(TEXTS),
    recipientCount: pick(NUMBERS),
    createdAt: pick(DATES),
    scheduledAt: pick([null, ...DATES]),
    startedAt: pick([null, ...DATES]),
    updatedAt: pick(DATES),
    revision: pick(NUMBERS),
    completedAt: pick([null, ...DATES]),
    leaseOwner: null,
    leaseExpiresAt: null,
    leased: next() < 0.2,
    pendingCount: pick([0, 1, 5]),
    sentCount: pick(NUMBERS),
    failedCount: pick([0, 0, 2]),
    suppressedCount: pick(NUMBERS),
  });
  const recipient = (key) => (index) => ({
    id: `${key}-${index}`,
    email: pick(EMAILS),
    name: pick(TEXTS),
    inviteCode: pick([null, '', 'A', 'B C']),
    batchKey: key,
  });
  const batches = new Map(
    ['1', '2', '3', 'é', ''].map((id) => [
      id,
      list(3, (index) => ({ key: `k${index}`, recipients: list(4, recipient(`${id}/${index}`)) })),
    ]),
  );
  const results = list(5, () => ({
    errorCode: pick([0, 0, 0, 0, 1, 399, 400, 409, 422, 429, 499, 500]),
    message: pick(TEXTS),
  }));
  const isPresent = next() < 0.9;
  const campaign = row();
  const losesLease = next() < 0.1;
  const skipped = new Set(['1', '2', '3'].filter(() => next() < 0.2));
  const busy = new Set(['1', '2', '3'].filter(() => next() < 0.15));
  const { dependencies, delays } = unreliable(
    random,
    {
      campaigns: {
        create: pick(['1', '2']),
        updateDraft: next() < 0.8,
        finalizeDraft: next() < 0.9,
        unschedule: next() < 0.8,
        deleteUnsent: next() < 0.8,
        dueScheduled: ['1', '2', '3'].slice(0, Math.floor(next() * 4)),
        markDispatched: (id) => !skipped.has(id),
        get: isPresent ? campaign : undefined,
        list: { items: list(3, () => row()), nextCursor: pick([null, 'next']) },
        listRecipients: {
          items: list(3, () => ({
            id: pick(IDS),
            email: pick(EMAILS),
            name: pick(TEXTS),
            userId: pick([null, 'u']),
            status: pick(['pending', 'sent', 'failed', 'suppressed']),
            error: pick([null, ...TEXTS]),
            sentAt: pick([null, ...DATES]),
          })),
          nextCursor: null,
        },
        claim: (id) => (busy.has(id) ? null : `lease-${id}`),
        renew: () => !losesLease,
        release: undefined,
        nextBatch: (id) => batches.get(id)?.shift() ?? null,
        recordOutcomes: undefined,
        requeueFailed: undefined,
        complete: undefined,
      },
      audience: {
        ...groups,
        usersWithFlag: (flag) => flagged[flag],
        pendingInviteCodes: (emails) =>
          new Map(emails.map((email) => [email, inviteCode(email)]).filter(([, code]) => code !== undefined)),
      },
      suppressions: {
        list: { items: list(2, () => suppression(pick)), nextCursor: null },
        add: suppression(pick),
        delete: next() < 0.8,
        suppressedAmong: (emails) => new Set(emails.filter((email) => suppressed.has(email))),
      },
      email: {
        send: undefined,
        sendBatch: (messages) =>
          messages.map(({ to }, index) => ({ to, ...(results[index] ?? { errorCode: 0, message: 'm' }) })),
      },
      logger: logger(),
    },
    0.03,
  );

  const scheduledAt = pick([undefined, undefined, NOW + 1, NOW + YEAR, NOW, NOW - 1, NOW + YEAR + 1]);
  const schedule = scheduledAt === undefined ? partial({ scheduledAt }, 0.5) : { scheduledAt: new Date(scheduledAt) };
  const auth = authOf(random);
  const id = pick(['1', '2', '3']);
  const page = partial({ cursor: pick(IDS), limit: pick(['1', '100', '']) }, 0.4);
  const draft = { ...content, category: pick([category, null]), audience };
  const settings = { secret: usually('unsubscribe-secret', ['']), address: pick(['FUTO, <Austin> & co', '']) };
  const parameters = {
    preview: [
      {
        ...content,
        category,
        ...partial({ recipient: pick([{ email: pick(EMAILS), name: pick(TEXTS) }, undefined]) }, 0.5),
      },
    ],
    sendTest: [{ ...content, category, to: pick(EMAILS), ...partial({ name: pick([...TEXTS, undefined]) }, 0.4) }],
    resolveAudience: [audience, category],
    createCampaign: [auth, { ...content, category, audience, expectedRecipientCount, ...schedule }],
    saveDraft: [auth, draft, ...pick([[], [undefined], [id], [id]])],
    sendDraft: [id, { expectedRecipientCount, ...schedule }],
    unscheduleCampaign: [id],
    deleteCampaign: [id],
    runDueCampaigns: [],
    listCampaigns: [{ ...page, ...partial({ stage: pick(['draft', undefined]) }, 0.5) }],
    getCampaign: [id],
    listRecipients: [id, { ...page, ...partial({ status: pick(['sent', undefined]) }, 0.5) }],
    retryCampaign: [id],
    listSuppressions: [{ ...page, ...partial({ q: pick(TEXTS) }, 0.4) }],
    addSuppression: [
      auth,
      {
        email: pick(EMAILS),
        reason: pick(['unsubscribed', 'complained', 'bounced']),
        ...partial({ detail: pick([...TEXTS, undefined]) }, 0.4),
      },
    ],
    removeSuppression: [id],
    dispatch: [id],
  };
  return {
    dependencies,
    delays,
    parameters: parameters[method],
    prepare: () =>
      Object.assign(env, { EMAIL_UNSUBSCRIBE_SECRET: settings.secret, EMAIL_POSTAL_ADDRESS: settings.address }),
  };
};

describe('email service', () => {
  const settings = { ...env };

  beforeAll(() => stopDate(NOW));
  afterAll(() => Object.assign(env, settings));

  compareServices('EmailService', Original, EmailService, scenario, {
    normalize: (seen, method) => {
      const { outcome, log } = withoutHash(seen);
      return { outcome, log: STARTS_WORK.has(method) ? byOrigin(log) : log };
    },
    reached: {
      sendTest: ['Marketing email needs EMAIL_UNSUBSCRIBE_SECRET to sign unsubscribe links'],
      resolveAudience: ['Unknown feature flag: nope'],
      createCampaign: [
        'Marketing email needs EMAIL_UNSUBSCRIBE_SECRET to sign unsubscribe links',
        'Pick a send time in the future',
        'Campaigns can be scheduled at most a year ahead',
        'The audience has no recipients',
        /^\d recipient\(s\) have no unused allowlist invite, so their invite code or button would be empty$/,
        /^The audience now resolves to \d+ recipients, not the (1|99|0.5) confirmed$/,
      ],
      saveDraft: ['Only drafts can be edited', 'Email campaign 1 not found'],
      sendDraft: [
        'Email campaign 1 not found',
        'Only drafts can be sent',
        'Choose whether this email is transactional or marketing',
        'Add a subject and a message before sending',
        'The draft changed while it was being sent',
      ],
      unscheduleCampaign: ['Only scheduled campaigns that have not started sending can be unscheduled'],
      deleteCampaign: ['Only drafts and scheduled campaigns that have not started can be deleted'],
      retryCampaign: [
        'Only campaigns that have started sending can be retried',
        'Every recipient already received the campaign',
        'The campaign is still sending',
      ],
      removeSuppression: ['Email suppression 1 not found'],
    },
  });
});
