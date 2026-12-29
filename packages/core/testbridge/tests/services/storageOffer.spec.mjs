import { ConflictException } from '@nestjs/common';
import { env } from '@oracle/env.ts';
import { StorageGrantEmailService as OriginalEmails } from '@oracle/services/storageGrantEmail.service.ts';
import { StorageOfferService as OriginalOffers } from '@oracle/services/storageOffer.service.ts';
import { setImmediate } from 'node:timers/promises';
import { StorageGrantEmailService } from 'src/services/storageGrantEmail.service.js';
import { StorageOfferService } from 'src/services/storageOffer.service.js';
import { billingRows, USERS } from '../../js/billing.mjs';
import { compareServices, NOW, sync, TEXTS } from '../../js/services.mjs';

const FAILURES = [new Error('unreachable'), new TypeError(''), new ConflictException('Claim count changed.')];
const EMAILS = ['ada@futo.org', 'a@b@c', 'nobody', '', '@futo.org', 'Привет@пример.рф', '\u{1F600}b@futo.org'];
const TEMPLATES = [null, 'generic', 'thank_you', ''];

const offers = (random) => {
  const { next, pick, list } = random;
  const { at, integer, maybe, recent } = billingRows(random);
  const soon = () => pick([null, null, new Date(NOW), new Date(NOW + 1000), new Date(NOW + 2000), at(3), at(-3)]);
  const terms = () => ({
    name: pick(TEXTS),
    roleIds: list(2, () => '123456789012345678'),
    discordUserIds: list(2, () => '223456789012345678'),
    ...pick([{}, { isCredit: next() < 0.8, creditExpiresAt: soon() }, { isCredit: true }]),
    freeGigabytes: pick([0, 0.5, 5, 1500, 1_000_000]),
    requiresSubscription: next() < 0.5,
    keepMinimum: next() < 0.5,
    endsAt: soon(),
    emailTemplate: pick(TEMPLATES),
  });
  const offer = ({ isCredit = false, creditExpiresAt = null, ...allowance } = terms()) => ({
    id: 'offer',
    ...allowance,
    createdBy: 'staff',
    createdAt: recent(10),
    closedAt: pick([null, null, null, recent(2)]),
    closedBy: pick([null, 'staff']),
    editHistory: pick([
      null,
      {},
      { entries: [] },
      {
        entries: [
          { changedBy: 'x', name: 'old' },
          { changedBy: 'y', extra: [null, { a: 1 }] },
        ],
      },
    ]),
    isCredit,
    creditExpiresAt,
    ...pick([{}, { extra: pick([1, null, 'x']) }]),
  });
  const count = () => pick([{}, { claimCount: pick(['3', 0, 7, null, undefined, '', 'abc', '1e2']) }]);
  const claim = () => ({
    entitlementId: pick([null, 'e1']),
    creditId: pick([null, 'k1']),
    userId: pick([null, '', ...USERS]),
    email: pick([null, ...EMAILS]),
    discordUserId: '123456789012345678',
    claimedAt: recent(4),
    revokedAt: pick([null, recent(2)]),
    freeGigabytes: pick([null, 5]),
    requiresSubscription: pick([null, true, false]),
    keepMinimum: pick([null, true, false]),
    endsAt: pick([null, at(3)]),
  });
  const refused = () => ({
    status: pick([
      ...['closed', 'link_changed', 'ineligible', 'already_claimed', 'already_granted'],
      ...['link_required', 'disabled', 'offer_changed'],
    ]),
  });

  const dependencies = {
    offers: {
      create: offer,
      update: () => ({ ...offer(), ...count() }),
      list: () => list(4, () => ({ ...offer(), ...count() })),
      get: () => maybe(0.85, offer),
      claims: () => list(5, claim),
      close: () => maybe(0.7, () => ({ id: 'offer' })),
      preview: () =>
        next() < 0.3
          ? refused()
          : {
              status: 'available',
              offer: offer(),
              user: { id: pick(USERS), email: pick(EMAILS), disabled: next() < 0.2 },
            },
      claim: () =>
        next() < 0.3 ? refused() : { status: 'claimed', ...pick([{ entitlementId: 'e1' }, { creditId: 'k1' }]) },
    },
    accounts: {
      sumStoredBytesByOwner: (ids) =>
        new Map(ids.filter(() => pick([true, true, false])).map((id) => [id, pick([0, 5e12, 0.5])])),
    },
    billing: { getPayerId: (id) => pick([id, 'owner']) },
  };
  const member = { discordUserId: '123456789012345678', roleIds: list(2, () => '1') };
  const revisions = pick([{}, { expectedRevision: 2 }, { expectedRevision: undefined }]);
  const update = { ...terms(), expectedRevision: 1, expectedClaimCount: 0, upgradeCount: integer(3) };
  const id = pick(['offer', '']);
  const run = pick([
    (sut) => sut.create('staff', terms()),
    (sut) => sut.create('staff', terms()),
    (sut) => sut.update('staff', id, update),
    (sut) => sut.list(),
    (sut) => sut.claims(id),
    (sut) => sut.close('staff', id),
    (sut) => sut.announcement(id),
    (sut) => sut.announcement(id),
    (sut) => sut.preview(id, member),
    (sut) => sut.preview(id, member),
    (sut) => sut.claim(id, { ...member, expectedUserId: 'ada', ...revisions }),
  ]);
  return { dependencies, run };
};

compareServices({
  ...{ Original: OriginalOffers, Ported: StorageOfferService, env, scenario: offers },
  rounds: 5000,
  failures: FAILURES,
  sees: [
    'Choose an end date in the future',
    'Storage offer offer created by staff',
    'edited by staff at revision 3, upgraded 2 grants',
    'Storage offer not found',
    'This offer is no longer open',
    'Storage offer offer closed by staff',
    'claimed as reward e1',
    'claimed as reward k1',
    'Claim count changed.',
    'returned',
  ],
});

const emails = (random, { note }) => {
  const { next, pick, list } = random;
  const { at, settings } = billingRows(random);
  const deadline = new AbortController();
  AbortSignal.timeout = (delay) => {
    note('timeout', delay);
    return deadline.signal;
  };
  const late = pick([undefined, undefined, 'reasons', 'getPayerId', 'getFeatureOverrides', 'listForUser', 'send']);
  // A real deadline passes between two turns of the event loop.
  const punctually = (name, answer) => async () => {
    if (name === late) {
      await setImmediate();
      deadline.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
      await setImmediate();
    }
    return answer();
  };
  const isEnabled = next() < 0.9;
  const user = { id: 'ada', email: pick(EMAILS), disabled: next() < 0.1, name: 'Ada' };
  const entitlement = {
    id: pick(['e1', '']),
    freeGigabytes: pick([null, 0, 1500]),
    requiresSubscription: next() < 0.5,
    keepMinimum: next() < 0.5,
    endsAt: pick([null, at(3)]),
    reason: 'gift',
    ...pick([{}, { isCredit: true }, { isCredit: false }]),
  };

  const dependencies = {
    billing: { getPayerId: punctually('getPayerId', () => pick(['ada', 'ada', 'owner'])) },
    users: {
      getFeatureOverrides: punctually('getFeatureOverrides', () =>
        list(2, () => ({ flag: pick(['billing', 'families', 'unknown']), value: next() < 0.5 })),
      ),
    },
    groups: {
      listForUser: punctually('listForUser', () =>
        list(2, () => ({
          ...{ id: 'g', name: 'Testers', joinedAt: at(-1) },
          stage: pick([null, 'beta', 'ga']),
          flags: pick([[], ['billing']]),
        })),
      ),
    },
    email: { isEnabled: sync(() => isEnabled), send: punctually('send', () => undefined) },
    suppressions: {
      reasons: punctually('reasons', () => pick([[], [], [], ['unsubscribed'], ['bounced'], ['complained']])),
    },
  };
  const template = pick(['generic', 'generic', 'thank_you', 'thank_you', null, undefined, '']);
  const run = pick([
    (sut) => sut.send(user, entitlement, template),
    (sut) => sut.send(user, entitlement, template),
    (sut) => sut.send(user, entitlement),
  ]);
  return { settings, dependencies, run };
};

describe('with a deadline that the scenario sets', () => {
  const { timeout } = AbortSignal;
  afterAll(() => {
    AbortSignal.timeout = timeout;
  });

  compareServices({
    ...{ Original: OriginalEmails, Ported: StorageGrantEmailService, env, scenario: emails },
    rounds: 3000,
    failures: FAILURES,
    sees: [
      'Failed to send storage grant email for entitlement e1',
      'The operation was aborted due to timeout',
      'Storage grant notification',
      'returned',
    ],
  });
});
