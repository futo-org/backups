const JUNK = [
  null,
  true,
  false,
  0,
  -1,
  1,
  2.5,
  1e21,
  1e-7,
  9_007_199_254_740_993,
  '',
  ' ',
  'a',
  'abc',
  '12',
  ' 7 ',
  '0x1f',
  'true',
  'False',
  '1',
  'null',
  'é\u{1F600}',
  'a\nb',
  '\u007F',
  '\u2028x',
  [],
  [null],
  ['a'],
  [1, 2],
  {},
  { a: 1 },
  { length: 3 },
];
const SPECIAL = [undefined, Number.NaN, Number.POSITIVE_INFINITY, new Date(1_767_225_600_123), [undefined]];
const KEYS = ['extra', 'id', '__proto__', 'constructor', '0', 'a-b', 'é', ''];

const TEXTS = {
  email: [
    'a@b.co',
    'First.Last+tag@Sub.Example.com',
    'a..b@c.de',
    '.a@b.co',
    'a@b',
    'é@b.co',
    "o'neil@x.org",
    'a@-b.co',
  ],
  uuid: [
    '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
    '3F2504E0-4F89-71D3-BA0C-0305E82C3301',
    '00000000-0000-0000-0000-000000000000',
    'ffffffff-ffff-ffff-ffff-ffffffffffff',
    '3f2504e0-4f89-91d3-9a0c-0305e82c3301',
    '3f2504e0-4f89-41d3-ca0c-0305e82c3301',
    '3f2504e04f8941d39a0c0305e82c3301',
  ],
  url: [
    'http://xn--a.com',
    'http://xn--xn--a-yoc.com',
    'http://xn--/',
    'http://\u00ad.com',
    'http://\ufb00.example.com',
    'http://1.2.3.08',
    'http://a..b.com',
    'https://exa\nmple.com/a\tb',
    'http://a_b.example.com',
    'non-special://xn--a/x',
    'https://example.com/a?b=c#d',
    'http://localhost:3000',
    'ftp://example.com',
    'HTTPS://EXAMPLE.com',
    'https:/example.com',
    'mailto:a@b.co',
    ' https://example.com ',
    'https://a b',
    'https://exa_mple.com',
    '//example.com',
    'http://1.2.3.4',
    'https://[::1]/',
  ],
  datetime: [
    '2026-01-02T03:04:05Z',
    '2026-01-02T03:04:05.678Z',
    '2024-02-29T23:59Z',
    '2026-02-29T00:00:00Z',
    '2026-01-02T03:04:05+02:00',
    '2026-01-02T03:04:05-23:59',
    '2026-01-02T03:04:05',
    '2026-01-02',
    '2026-13-02T03:04:05Z',
    '0000-01-01T00:00:00Z',
    '9999-12-31T23:59:59.123456Z',
  ],
  date: ['2026-01-02', '2024-02-29', '2023-02-29', '2026-1-2', '2026-01-02T00:00:00Z', '1900-02-29', '2000-02-29'],
  text: [
    '0 3 * * *',
    '*/5 0-6 1,15 jan mon',
    '0 0 31 2 *',
    '@daily',
    '* * *',
    '61 * * * *',
    '0 0 0 1 1 0',
    'UTC',
    'Europe/Paris',
    'America/New_York',
    'Mars/Base',
    'US',
    'us',
    'fr',
    'UK',
    'EU',
    'ZZ',
    'BU',
    'example.com',
    '@Example.com',
    ' @sub.example.co.uk ',
    '-bad.com',
    'abcdef0123456789',
    'one two',
    'ab-yz',
    'https://example.com',
    '123456789012345678',
    '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  ],
};
TEXTS.guid = TEXTS.uuid;

export const random = (seed) => {
  let state = seed;
  const next = () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  return {
    chance: (odds) => next() < odds,
    below: (limit) => Math.floor(next() * limit),
    pick: (items) => items[Math.floor(next() * items.length)],
  };
};

const define = (target, key, value) =>
  Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });

export class Inputs {
  constructor(source, isPlain, accepts) {
    this.random = source;
    this.isPlain = isPlain;
    this.accepts = accepts;
  }

  junk() {
    const { chance, pick } = this.random;
    return structuredClone(!this.isPlain && chance(0.2) ? pick(SPECIAL) : pick(JUNK));
  }

  length(def) {
    const { chance, pick, below } = this.random;
    const limits = (def.checks ?? [])
      .map((check) => check._zod.def)
      .flatMap((check) => [check.minimum, check.maximum, check.length])
      .filter((limit) => typeof limit === 'number');
    return limits.length > 0 && chance(0.8) ? Math.max(0, pick(limits) + below(3) - 1) : below(5);
  }

  string(def) {
    const { chance, pick, below } = this.random;
    const known = TEXTS[def.format];
    if (known && chance(0.9)) {
      return pick(known);
    }
    if (chance(0.4)) {
      return pick(TEXTS.text);
    }
    const length = Math.min(this.length(def), 12_000);
    const letters = pick(['a', 'abc', 'Az09', 'x- ', '\u{1F600}']);
    return `${below(20) === 0 ? ' ' : ''}${letters.repeat(Math.ceil(length / letters.length)).slice(0, letters === '\u{1F600}' ? length * 2 : length)}`;
  }

  number(def) {
    const { chance, pick, below } = this.random;
    const limits = (def.checks ?? []).map((check) => check._zod.def.value).filter((limit) => typeof limit === 'number');
    if (limits.length > 0 && chance(0.6)) {
      return pick(limits) + pick([-1, -0.5, 0, 0, 0.5, 1]);
    }
    return pick([0, 1, 3, 5, 10, 0.3, 0.7, 42, -7, 1.5, below(1000), 2 ** 53, -(2 ** 53), 1e300]);
  }

  object(def) {
    const { chance, pick } = this.random;
    const output = {};
    for (const [key, schema] of Object.entries(def.shape)) {
      if (this.accepts || !chance(0.06)) {
        const value = this.value(schema);
        if (value !== undefined || !this.isPlain) {
          define(output, key, value);
        }
      }
    }
    if (!this.accepts && chance(0.1)) {
      define(output, pick(KEYS), this.junk());
    }
    return output;
  }

  known(schema) {
    const { chance, pick, below } = this.random;
    const { def } = schema._zod;
    switch (def.type) {
      case 'string': {
        return this.string(def);
      }
      case 'number': {
        return this.number(def);
      }
      case 'boolean': {
        return chance(0.5);
      }
      case 'null': {
        return null;
      }
      case 'date': {
        return this.isPlain ? pick(TEXTS.datetime) : new Date(1_700_000_000_000 + below(1_000_000_000));
      }
      case 'enum': {
        return pick(Object.values(def.entries));
      }
      case 'literal': {
        return pick(def.values);
      }
      case 'array': {
        return Array.from({ length: Math.min(this.length(def), this.accepts ? 4 : 60) }, () => this.value(def.element));
      }
      case 'object': {
        return this.object(def);
      }
      case 'record': {
        const output = {};
        for (let index = below(4); index > 0; index--) {
          define(output, chance(0.8) ? String(this.value(def.keyType)) : pick(KEYS), this.value(def.valueType));
        }
        return output;
      }
      case 'union': {
        return this.value(pick(def.options));
      }
      case 'optional': {
        return chance(0.3) ? undefined : this.value(def.innerType);
      }
      case 'nullable': {
        return chance(0.3) ? null : this.value(def.innerType);
      }
      case 'default':
      case 'prefault':
      case 'readonly':
      case 'nonoptional': {
        return this.value(def.innerType);
      }
      case 'pipe': {
        const side = this.accepts ? this.isPlain : chance(0.7);
        return this.value(side || def.out._zod.def.type === 'transform' ? def.in : def.out);
      }
      default: {
        return this.junk();
      }
    }
  }

  /** Mostly valid with scattered mistakes, or, given `accepts`, valid wherever a few attempts find a valid value. */
  value(schema) {
    if (!this.accepts) {
      return this.random.chance(0.03) ? this.junk() : this.known(schema);
    }
    let value = this.known(schema);
    for (let attempt = 0; attempt < 30 && !this.accepts(schema, value); attempt++) {
      value = this.known(schema);
    }
    return value;
  }
}

export const tagged = (value) => {
  if (value === undefined) {
    return { $undefined: true };
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    return { $number: String(value) };
  }
  if (value instanceof Date) {
    return { $date: value.getTime() };
  }
  if (Array.isArray(value)) {
    return Array.from(value, (item) => tagged(item));
  }
  if (typeof value === 'object' && value !== null) {
    const output = {};
    for (const [key, item] of Object.entries(value)) {
      define(output, key, tagged(item));
    }
    return output;
  }
  return value;
};
