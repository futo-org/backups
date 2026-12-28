import fs from 'node:fs';
import path from 'node:path';

const rename = ({ id, displayName, note, kind, limits }) => ({ id, displayName, note, kind, limits });

const describePatch = (patch) => {
  if (patch.name === undefined) {
    return 'keep';
  }
  return patch.name === null ? 'clear' : `set ${patch.name}`;
};

const accounts = [
  { id: 'a', displayName: 'Ada', note: null, kind: 'family-plan', limits: [1, 2.5] },
  { kind: 'single', limits: [], note: 'x', displayName: '\u{1F600}"\\', id: '' },
  { id: 'b', displayName: undefined, note: null, kind: 'single', limits: [1e21, -0, 1e-7] },
];

const events = [
  { type: 'opened', at: 5 },
  { type: 'closed', reason: null },
  { type: 'closed', reason: 'done' },
  { type: 'moved', object: 'crate', rest: [1, null] },
];

const invoices = [
  { object: 'invoice', rest: { a: 1 }, row: 'r', value: null, type: 'draft' },
  { type: '', value: 'v', row: '', rest: {}, object: '' },
];

const describeInvoice = ({ object, rest, row, value, type }) => ({ object, rest, row, value, type });

const patches = [{}, { name: null }, { name: '' }, { name: 'new' }];

const fixture = {
  accounts: accounts.map((account) => ({
    input: JSON.stringify(account),
    output: JSON.stringify(rename(JSON.parse(JSON.stringify(account)))),
  })),
  invoices: invoices.map((invoice) => ({
    input: JSON.stringify(invoice),
    output: JSON.stringify(describeInvoice(invoice)),
  })),
  patches: patches.map((patch) => ({ input: JSON.stringify(patch), output: describePatch(patch) })),
  events: events.map((event) => ({ input: JSON.stringify(event), output: JSON.stringify({ ...event }) })),
};

fs.writeFileSync(path.join(import.meta.dirname, 'fixtures/model.json'), `${JSON.stringify(fixture, null, 2)}\n`);
