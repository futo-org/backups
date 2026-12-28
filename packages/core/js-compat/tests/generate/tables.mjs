import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { localZone, zoneNames } from './zone-names.mjs';

const letters = Array.from({ length: 26 }, (_, index) => String.fromCodePoint(65 + index));
const pairs = letters.flatMap((first) => letters.map((second) => first + second));
const codes = [...pairs, ...Array.from({ length: 1000 }, (_, index) => String(index).padStart(3, '0'))].toSorted();
const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
const quote = (text) => `"${text.replaceAll('"', String.raw`\"`)}"`;
const nbsp = '\u00A0';

const aliases = codes.flatMap((code) => {
  const region = new Intl.Locale(`und-${code}`).region;
  return region === code ? [] : [`    (${quote(code)}, ${quote(region)}),`];
});
const regions = codes.flatMap((code) => {
  const name = names.of(code);
  return name === undefined ? [] : [`    (${quote(code)}, ${quote(name)}),`];
});
const currencies = pairs
  .flatMap((pair) => letters.map((letter) => pair + letter))
  .flatMap((code) => {
    const format = new Intl.NumberFormat('en-US', { style: 'currency', currency: code });
    const digits = format.resolvedOptions().maximumFractionDigits;
    const text = format.format(1);
    const prefix = text.slice(0, text.indexOf('1'));
    if (digits === 2 && prefix === code + nbsp) {
      return [];
    }
    const symbol = prefix === code + nbsp ? 'None' : `Some(${quote(prefix.replaceAll(nbsp, String.raw`\u{a0}`))})`;
    return [`    (${quote(code)}, ${digits}, ${symbol}),`];
  });

process.env.TZ = 'UTC';
const localZones = zoneNames.toSorted().flatMap((name) => {
  const zone = localZone(name);
  return zone === name && !name.startsWith('SystemV/') ? [] : [`    (${quote(name)}, ${quote(zone ?? '')}),`];
});

const { icu, cldr } = process.versions;
const source = `pub(crate) static REGION_ALIASES: &[(&str, &str)] = &[
${aliases.join('\n')}
];

pub(crate) static REGION_NAMES: &[(&str, &str)] = &[
${regions.join('\n')}
];

pub(crate) static CURRENCIES: &[(&str, usize, Option<&str>)] = &[
${currencies.join('\n')}
];

pub(crate) static LOCAL_ZONES: &[(&str, &str)] = &[
${localZones.join('\n')}
];
`;
writeFileSync(join(import.meta.dirname, '../../src/tables.rs'), source);
console.log(
  `ICU ${icu}, CLDR ${cldr}: ${aliases.length} aliases, ${regions.length} regions, ${currencies.length} currencies`,
);
