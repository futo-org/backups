import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const zoneNames = [
  ...readFileSync(join(import.meta.dirname, 'zone-names.txt'), 'utf8')
    .trim()
    .split('\n'),
  ...'ACT AET AGT ART AST BET BST CAT CNT CST CTT EAT ECT IET IST JST MIT NET NST PLT PNT PRT PST SST VST'.split(' '),
  ...'US/Pacific-New Canada/East-Saskatchewan'.split(' '),
  ...'AST4 AST4ADT CST6 CST6CDT EST5 EST5EDT HST10 MST7 MST7MDT PST8 PST8PDT YST9 YST9YDT'
    .split(' ')
    .map((name) => `SystemV/${name}`),
];

// What `Intl.DateTimeFormat().resolvedOptions().timeZone` is when the process starts with this TZ.
export const localZone = (name) => {
  const before = process.env.TZ;
  process.env.TZ = name;
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
  process.env.TZ = before;
  return timeZone;
};
