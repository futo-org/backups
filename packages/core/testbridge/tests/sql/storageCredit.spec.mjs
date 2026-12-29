import { env } from '@oracle/env.ts';
import * as original from '@oracle/repositories/storageCredit.repository.ts';
import * as ported from 'src/repositories/storageCredit.repository.js';
import { compareRepositories, fakeClock, observe } from '../../js/differential.mjs';
import { randomSource } from '../../js/random.mjs';

const DAY = 86_400_000;
const today = new Date(Date.UTC(2026, 0, 31));
const dayFrom = (days) => new Date(today.getTime() + days * DAY);
const at = new Date(1000);
const later = dayFrom(365);

const credit = {
  id: 'k1',
  userId: 'u1',
  source: 'staff',
  reference: 'r1',
  megabyteMonths: '500000',
  reason: 'gift',
  createdBy: 'staff',
  createdAt: at,
  endsAt: null,
  revokedAt: null,
  revokedBy: null,
};

const issued = {
  userId: 'u1',
  source: 'staff',
  reference: 'r1',
  megabyteMonths: 500_000,
  reason: 'gift',
  createdBy: 'staff',
  createdAt: at,
  endsAt: null,
};

const issuedByOffer = {
  userId: 'u1',
  source: 'offer',
  reference: 'o1/u1',
  megabyteMonths: 500_000,
  createdAt: at,
  createdBy: 'staff',
  reason: 'Discord offer: Supporters',
  endsAt: later,
};

const existing =
  (row = {}) =>
  (sql) =>
    sql.startsWith('insert') ? [] : [{ ...credit, ...row }];

const withoutMeter = {
  day: null,
  usageRecordId: null,
  periodStart: null,
  periodEnd: null,
  anchorDay: null,
  funded: null,
  byteDays: null,
  required: null,
};

const meter = { userId: 'u1', day: today, userIds: ['u1', 'u2'], excessBytes: 5e12 };

const period = { periodStart: today, periodEnd: dayFrom(28), anchorDay: 31 };

const record = {
  billingSubscriptionId: 's1',
  userIds: ['u1', 'u2'],
  billableBytes: 5e12,
  entitled: false,
  megabyteMonths: 178_571,
  unitAmountDecimal: '0.0005',
  currency: 'usd',
  day: today,
};

const meterAnswers =
  ({ user = [{ id: 'u1' }], recorded = [], previous = [], lots = [], inserted = [{ id: 'r1' }], records = [] } = {}) =>
  (sql) => {
    if (sql.startsWith('select "id" from "users"')) {
      return user;
    }
    if (sql.startsWith('select "id" from "storageCreditDays"')) {
      return recorded;
    }
    if (sql.startsWith('select * from "storageCreditDays"')) {
      return previous;
    }
    if (sql.startsWith('insert into "billingUsageRecords"')) {
      return inserted;
    }
    if (sql.startsWith('select "megabyteMonths", "entitled"')) {
      return records;
    }
    if (sql.startsWith('select "lot"')) {
      return lots;
    }
    return sql.startsWith('insert into "storageCreditDays"') ? [{ id: 'd1' }] : [];
  };

compareRepositories({
  Original: original.StorageCreditRepository,
  Ported: ported.StorageCreditRepository,
  rows: [credit],
  rowsOf: {
    revoke: [{ id: 'k1' }],
    balances: [{ ...credit, spent: null, ...withoutMeter }],
    payers: [
      { userId: 'u2', first: at, latest: null },
      { userId: 'u1', first: at, latest: later },
    ],
    record: meterAnswers({ lots: [{ ...credit, spent: '1' }] }),
  },
  answers: {
    issue: [
      existing(),
      existing({ source: 'offer', reference: 'o1/u1', reason: 'Discord offer: Supporters', endsAt: later }),
      existing({ userId: 'u2' }),
      existing({ megabyteMonths: '500001' }),
      existing({ endsAt: at }),
      existing({ reason: 'other' }),
      existing({ createdBy: 'other' }),
      existing({ createdAt: later, revokedAt: at, revokedBy: 'staff' }),
    ],
  },
  cases: {
    issue: [[issued], [issuedByOffer], [{ ...issued, source: 'purchase', endsAt: later }]],
    revoke: [['u1', 'k1', 'staff']],
    balances: [
      ['u1', today],
      ['u1', new Date(today.getTime() - 1)],
      ['u1', new Date(today.getTime() + 1), undefined],
      ['u1', today, async () => 1e12],
    ],
    payers: [[]],
    record: [[meter], [meter, undefined], [meter, { period, record }]],
  },
});

const compare = async (method, parameters, answer) => {
  const expected = await observe(original.StorageCreditRepository, method, parameters, answer);
  expect(await observe(ported.StorageCreditRepository, method, parameters, answer)).toStrictEqual(expected);
  return expected;
};

describe('the credits of random wallets', () => {
  fakeClock();

  const wallet = ({ next, pick, list }) => {
    const integer = (limit) => Math.floor(next() * limit);
    const isSpent = next() < 0.3;
    const lots = list(4, (index) => ({
      ...credit,
      id: `k${index}`,
      source: pick(['staff', 'offer', 'purchase']),
      megabyteMonths: pick(['1', '250000', '499999', '500000', '3000000']),
      spent: isSpent ? null : pick([null, '0', '1', '250000']),
      createdAt: pick([at, at, dayFrom(0), dayFrom(1)]),
      endsAt: pick([null, null, dayFrom(0), dayFrom(2)]),
      revokedAt: pick([null, null, null, at]),
    }));
    const start = pick([0, -1, -1, -5, -27]);
    const metered = {
      id: 'd0',
      userId: 'u1',
      usageRecordId: pick([null, null, 'r0']),
      day: dayFrom(start + pick([0, -1])),
      userIds: ['u1'],
      periodStart: dayFrom(pick([start, -27])),
      periodEnd: dayFrom(pick([0, 1, 20, 20, 31])),
      anchorDay: pick([1, 30, 31]),
      byteDays: pick(['0', '9007199254740993', String(integer(1e6) * 1e10)]),
      required: pick(['0', '500000', '700000']),
      funded: pick(['0', '1', '500000', '700000']),
    };
    return { integer, lots, metered };
  };

  it('are balanced as in the original', async () => {
    const seen = new Set();
    for (let seed = 0; seed < 4000; seed++) {
      const random = randomSource(seed);
      const { pick, next } = random;
      const { lots, metered } = wallet(random);
      const { id: _id, userId: _userId, userIds: _userIds, ...columns } = metered;
      const joined = next() < 0.7 ? columns : withoutMeter;
      const now = new Date(today.getTime() + pick([0, 0, 1, -1, DAY / 2]));
      const bytes = pick([0, 1e9, 1e11, 1e12, 1.5e13, 1e14]);
      const currentBytes = pick([undefined, async () => bytes, async () => bytes]);
      const rows = lots.map((lot) => ({ ...lot, ...joined }));
      const { value } = await compare('balances', ['u1', now, currentBytes], rows);
      seen.add(value && `${value.access} ${value.covered > 0 ? 'covered' : 'uncovered'} ${!!value.periodEnd}`);
    }
    expect([...seen].sort()).toEqual([
      'false covered true',
      'false uncovered false',
      'false uncovered true',
      'true covered true',
      'true uncovered false',
      'true uncovered true',
      undefined,
    ]);
  });

  it('pay for days as in the original', async () => {
    const seen = new Set();
    const { BILLING_MINIMUM_MEGABYTE_MONTHS } = env;
    for (let seed = 0; seed < 6000; seed++) {
      const random = randomSource(seed);
      const { pick, list, next } = random;
      const { integer, lots, metered } = wallet(random);
      const answer = meterAnswers({
        user: next() < 0.97 ? [{ id: 'u1' }] : [],
        recorded: next() < 0.97 ? [] : [{ id: 'd1' }],
        previous: next() < 0.8 ? [metered] : [],
        lots,
        inserted: next() < 0.95 ? [{ id: 'r1' }] : [],
        records: list(4, () => ({ megabyteMonths: pick(['0', '1', '300000', 5, '3000000']), entitled: next() < 0.4 })),
      });
      const used = { ...meter, excessBytes: pick([0, 1, 1e12, integer(1e14)]) };
      const subscription = { period: { ...period, periodStart: pick([today, metered.periodStart]) }, record };
      const parameters = next() < 0.5 ? [used] : [used, subscription];
      env.BILLING_MINIMUM_MEGABYTE_MONTHS = pick([0, BILLING_MINIMUM_MEGABYTE_MONTHS, 500_000]);
      const { statements, error } = await compare('record', parameters, answer);
      const debits = statements.filter(([sql]) => sql.startsWith('insert into "storageCreditDebits"')).length;
      const isRecorded = statements.some(([sql]) => sql.startsWith('insert into "storageCreditDays"'));
      seen.add(error?.[0] ?? `${parameters.length === 2} ${isRecorded ? debits : 'skipped'}`);
    }
    env.BILLING_MINIMUM_MEGABYTE_MONTHS = BILLING_MINIMUM_MEGABYTE_MONTHS;
    expect([...seen].sort()).toEqual([
      'NoResultError',
      ...['false', 'true'].flatMap((isSubscribed) =>
        [0, 1, 2, 3, 4, 'skipped'].map((debits) => `${isSubscribed} ${debits}`),
      ),
    ]);
  });
});

describe('issueCredit', () => {
  fakeClock();

  it('issues credits by the function as by the class', async () => {
    expect(ported.issueCredit).not.toBe(original.issueCredit);
    const asClass = (issueCredit) =>
      class {
        constructor(db) {
          this.run = (value) => issueCredit(db, value);
        }
      };
    for (const answer of [[credit], existing(), existing({ userId: 'u2' }), []]) {
      const expected = await observe(asClass(original.issueCredit), 'run', [issued], answer);
      expect(await observe(asClass(ported.issueCredit), 'run', [issued], answer)).toStrictEqual(expected);
    }
  });
});
