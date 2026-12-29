const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export const randomSource = (seed) => {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  const int = (low, high) => low + Math.floor(next() * (high - low + 1));
  const pick = (list) => list[int(0, list.length - 1)];
  const chance = (probability) => next() < probability;
  const many = (low, high, make) => Array.from({ length: int(low, high) }, make);
  return { next, int, pick, chance, many };
};

const TEXT = [...'abcxyzABZ019 _-.,:;!?@#$%&*()+=/\\|<>{}[]~^`\'"', ..."\t\n\r\u0000\u0001\u001F\u007F\u0085\u00A0\uFEFF",
  ...'éßÅİıſŁĀΣσς中日ａ😀𝒳👨‍👩\u0301\u2028\u2029\u200B\uFFFD\uE000'];

const word = (random, high = 8, pool = TEXT) => random.many(0, high, () => random.pick(pool)).join('');


const mutate = (random, text, pool, rounds = 2) => {
  let units = [...text];
  for (let round = random.int(1, rounds); round > 0; round--) {
    const index = random.int(0, units.length);
    const kind = random.int(0, 4);
    if (kind === 0) {
      units.splice(index, 1);
    } else if (kind === 1) {
      units.splice(index, 0, random.pick(pool));
    } else if (kind === 2) {
      units.splice(index, 1, random.pick(pool));
    } else if (kind === 3) {
      units = units.slice(0, index);
    } else {
      units.splice(index, 0, ...units.slice(index, index + random.int(1, 5)));
    }
  }
  return units.join('');
};

const double = (random) => {
  switch (random.int(0, 8)) {
    case 0: {
      return random.int(-1000, 1000);
    }
    case 1: {
      return random.int(-100_000, 100_000) / 1000;
    }
    case 2: {
      return (random.next() - 0.5) * 10 ** random.int(-12, 25);
    }
    case 3: {
      const view = new DataView(new ArrayBuffer(8));
      view.setUint32(0, random.int(0, 4_294_967_295));
      view.setUint32(4, random.int(0, 4_294_967_295));
      const value = view.getFloat64(0);
      return Number.isNaN(value) ? 1 : value;
    }
    case 4: {
      return Number(`${random.int(0, 99_999)}.${random.int(0, 9999)}5`);
    }
    case 5: {
      return random.int(0, 1_000_000_000) * random.int(0, 10_000_000);
    }
    case 6: {
      return random.int(-2000, 2000) / 2 ** random.int(0, 12);
    }
    case 7: {
      return Number(`${random.pick(['', '-'])}${random.int(1, 9)}e${random.int(-25, 25)}`);
    }
    default: {
      return random.pick([0, -0, 1e21, 1e-6, 1e-7, 5e-324, 1.7976931348623157e308, 999_999_999_999_999, 2 ** 53, 0.1 + 0.2,
        0.499_999_999_999_999_94, 4_503_599_627_370_495.5, 1.005, 1.0049999999999999, 999.995, 1e15, 9.995]);
    }
  }
};
const text = (value) => (Object.is(value, -0) ? '-0' : String(value));

const JSON_POOL = [...'{}[]",:\\/ \t\n\rtfnu0123456789-+.eEabx\'#', '\u0000', '\u001F', 'é', '😀', '\u2028', '\u00A0', '\uFEFF', '\\u12', '\\ud83d', '\\ude00', '\r\n'];
const jsonString = (random) =>
  random.chance(0.2)
    ? `"${random.many(0, 4, () => random.pick([String.raw`\n`, String.raw`\u00e9`, String.raw`\ud83d\ude00`, String.raw`\ud83d`, String.raw`\/`, String.raw`\"`, String.raw`\ud83d\u0041`, 'x'])).join('')}"`
    : JSON.stringify(word(random, 6));
const jsonNumber = (random) =>
  random.chance(0.3)
    ? random.pick(['0', '-0', '-0.0', '1e400', '-1e400', '1e-400', '12345678901234567890', '0.1e+2', '1E5', '100000000000000000000000', '01', '1.', '-', '1e', '.5', '+1', '-01', '00', '1.e3', '2e+', '-x'])
    : text(double(random));
const jsonValue = (random, depth) => {
  const space = () => (random.chance(0.15) ? random.pick([' ', '\n', '\r\n', '\t', '\r', '  ']) : '');
  const kind = random.int(0, depth > 0 ? 9 : 5);
  if (kind <= 1) {
    return jsonNumber(random);
  }
  if (kind <= 3) {
    return jsonString(random);
  }
  if (kind <= 5) {
    return random.pick(['true', 'false', 'null', '[]', '{}', '""']);
  }
  if (kind <= 7) {
    return `[${space()}${random.many(0, 4, () => `${space()}${jsonValue(random, depth - 1)}${space()}`).join(',')}]`;
  }
  const key = () =>
    random.chance(0.5)
      ? random.pick(['"a"', '"b"', '"1"', '"0"', '"10"', '"01"', '"__proto__"', '"4294967294"', '"4294967295"', '"-1"', '""', '"constructor"'])
      : JSON.stringify(word(random, 6));
  return `{${space()}${random.many(0, 4, () => `${space()}${key()}${space()}:${space()}${jsonValue(random, depth - 1)}${space()}`).join(',')}}`;
};
const validJson = (random) => {
  for (;;) {
    const candidate = jsonValue(random, 3);
    try {
      JSON.parse(candidate);
      return candidate;
    } catch {
      continue;
    }
  }
};

export const ZONES = ['UTC', 'utc', 'Europe/Paris', 'Europe/Berlin', 'Europe/London', 'Europe/Dublin', 'Europe/Helsinki',
  'America/New_York', 'America/Los_Angeles', 'America/St_Johns', 'America/Santiago', 'America/Sao_Paulo',
  'America/Toronto', 'America/Asuncion', 'America/Nuuk', 'Australia/Lord_Howe', 'Australia/Sydney',
  'Australia/Adelaide', 'Asia/Kolkata', 'Asia/Kathmandu', 'Asia/Tehran', 'Asia/Beirut', 'Asia/Jerusalem', 'Asia/Gaza',
  'Africa/Casablanca', 'Africa/Cairo', 'Pacific/Apia', 'Pacific/Auckland', 'Pacific/Chatham', 'Antarctica/Troll',
  'Antarctica/Casey', 'Asia/Pyongyang', 'Atlantic/Azores', '+05:30', '-0330', 'EST5EDT', 'CET', 'Etc/GMT+12'];
const YEAR = 31_556_952_000;
const instant = (random, from = 1970, to = 2040) =>
  Math.floor(Date.UTC(from, 0, 1) + random.next() * (to - from) * YEAR);
const transitions = new Map();
const transitionNear = (random, zone) => {
  const key = `${zone}/${random.int(2015, 2036)}`;
  if (!transitions.has(key)) {
    const year = Number(key.split('/').at(-1));
    const format = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' });
    const offset = (at) => format.formatToParts(at).find((part) => part.type === 'timeZoneName').value;
    const found = [];
    for (let day = Date.UTC(year, 0, 1); day < Date.UTC(year + 1, 0, 1); day += 86_400_000) {
      let [low, high] = [day, day + 86_400_000];
      if (offset(low) === offset(high)) {
        continue;
      }
      while (high - low > 1000) {
        const middle = Math.floor((low + high) / 2000) * 1000;
        [low, high] = offset(middle) === offset(low) ? [middle, high] : [low, middle];
      }
      found.push(high);
    }
    transitions.set(key, found);
  }
  const found = transitions.get(key);
  return found.length === 0 ? instant(random, 2000, 2037) : random.pick(found);
};
const nearTransition = (random, zone) =>
  random.chance(0.3)
    ? instant(random, 1980, 2036)
    : transitionNear(random, zone) + random.int(-6 * 3600, 5 * 3600) * 1000 + random.pick([0, 0, 1, 500, 999]);

const cronField = (random, low, high, names) => {
  const value = () => (names && random.chance(0.2) ? random.pick(names) : random.int(low, high));
  switch (random.int(0, 11)) {
    case 0:
    case 1:
    case 2:
    case 3: {
      return '*';
    }
    case 4:
    case 5:
    case 6: {
      return String(value());
    }
    case 7: {
      return `*/${random.int(1, high + 3)}`;
    }
    case 8: {
      const from = random.int(low, high);
      return `${from}-${random.int(from, high)}`;
    }
    case 9: {
      const from = random.int(low, high);
      return `${from}-${random.int(from, high)}/${random.int(1, 9)}`;
    }
    case 10: {
      return random.many(2, 4, value).join(',');
    }
    default: {
      return `${random.int(low, high)}/${random.int(1, 20)}`;
    }
  }
};
const MONTHS = ['jan', 'feb', 'MAR', 'Apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sun', 'mon', 'TUE', 'wed', 'Thu', 'fri', 'sat'];
const PRESETS = ['@yearly', '@monthly', '@weekly', '@daily', '@hourly', '@minutely', '@secondly', '@weekdays', '@weekends', '@DAILY'];
const cronSource = (random) => {
  if (random.chance(0.05)) {
    return random.pick(PRESETS);
  }
  const daily = random.chance(0.4);
  const fields = [
    daily ? String(random.pick([0, 15, 30, 37, 45, 59])) : cronField(random, 0, 59),
    daily ? String(random.int(0, 5)) : cronField(random, 0, 23),
    daily ? '*' : cronField(random, 1, 31),
    random.chance(0.6) ? '*' : cronField(random, 1, 12, MONTHS),
    random.chance(0.6) ? '*' : cronField(random, 0, 7, WEEKDAYS),
  ];
  return (random.chance(0.25) ? [cronField(random, 0, 59), ...fields] : fields).join(random.chance(0.05) ? '  ' : ' ');
};
const CRON_POOL = [...'*/-,0123456789 ?LW#@.+', '\t', '\u00A0', '\u0085', 'sun', 'SUNDAY', 'jan', 'x', '60', '00', 'é', '\u212A', '99999999999999999999999', '9007199254740993-9007199254740992'];

const DATE_POOL = [...'0123456789:-+./, ()TZz', 'Jan', 'december', 'Mon', 'GMT', 'UTC', 'EST', 'pdt', 'AM', 'pm', ' ', '\u00A0', 'é', '24', '(x)', '\n', '\u2028', '-000000', '+002027'];
const pad = (value, length = 2) => String(value).padStart(length, '0');
const dateText = (random) => {
  const at = new Date(instant(random, 1, 2300));
  const [year, month, day] = [at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate()];
  const [hour, minute, second] = [at.getUTCHours(), at.getUTCMinutes(), at.getUTCSeconds()];
  const fraction = random.pick(['', '.1', '.12', '.123', '.123456', '.000123', `.${random.int(0, 999_999_999)}`, '.0001234567891']);
  const offset = random.pick(['', 'Z', '+00', '+00:00', '-05:00', '+05:30', '+0530', ' GMT', ' +0200', 'z', '-03', ' UTC-8', '+24:00', '+13:45']);
  const name = MONTHS[month - 1];
  const clock = `${pad(hour)}:${pad(minute)}`;
  return random.pick([
    () => `${pad(year, 4)}-${pad(month)}-${pad(day)}`,
    () => `${pad(year, 4)}-${pad(month)}-${pad(day)}T${clock}:${pad(second)}${fraction}${offset}`,
    () => `${pad(year, 4)}-${pad(month)}-${pad(day)}T${clock}${offset}`,
    () => `${pad(year, 4)}-${pad(month)}-${pad(day)} ${clock}:${pad(second)}${fraction}${offset}`,
    () => `${pad(year, 4)}-${pad(month)}`,
    () => pad(year, 4),
    () => `+${pad(year, 6)}-${pad(month)}-${pad(day)}T${clock}:${pad(second)}Z`,
    () => `-${pad(year, 6)}-${pad(month)}-${pad(day)}`,
    () => at.toUTCString(),
    () => at.toString(),
    () => `${name} ${day}, ${year} ${clock}`,
    () => `${day} ${name} ${year}`,
    () => `${month}/${day}/${year} ${hour % 12}:${pad(minute)}:${pad(second)} ${random.pick(['AM', 'PM', 'am'])}`,
    () => `${month}/${day}/${year % 100}`,
    () => `${name} ${day}`,
    () => `${pad(year, 4)}-${pad(month)}-${pad(day)}T24:00:00Z`,
    () => String(random.int(0, 99_999)),
  ])();
};

const URLS = ['https://futo.cloud', 'http://localhost:3020/api', 'https://user:p%40ss@example.com:8443/a/b?x=1&y=2#frag',
  'HTTPS://EXAMPLE.com:443/%7Ea/../b/./c', 'rest:https://restic:tok@host/repo', 'http://127.0.0.1:80/', 'http://[::1]:9000/x',
  'https://bücher.example/ä?ü=ö#ß', 'mailto:a@b.c', 'https://a.b/?a=b c&d=%zz+e', 'ftp://h:21/', 'http://0x7f.1/', 'data:text/plain,hi',
  'https://example.com/a|b"c<d>`{e}', 'http://a_b.c/', 'https://example.com//x\\y', 'file:///C:/x/../y', 'file:////a//b', 'file://h/x',
  'foo:/a/b', 'foo:///a', 'data:a  ?b', 'http://xn--a.b/', 'blob:https://a.b/c'];
const URL_POOL = [...'abcz019/:?#@&=%+.-_~![]{}|\\^`"<> \'()*,;$', '\t', '\n', 'é', 'ß', '😀', '\u200B', '%20', '%2F', '%c3%a9', '%zz', '..', '//', 'http:', '中', '０', '\u00AD', '。', 'xn--', 'C|', '/..'];
const HOSTS = (random) => `https://${mutate(random, random.pick(['example.com', '1.2.3.4', '[2001:db8::1]', 'bücher.de', 'a.b.c', 'localhost']), URL_POOL)}/`;

const queryText = (random) => {
  const key = () => random.pick(['a', 'b', 'a[b]', 'a[]', 'a[0]', 'a[1]', 'a[b][c]', 'a[][x]', 'a[2]', 'a[150]', '[]', '[0]', '__proto__', 'a[__proto__]', 'a[toString]', 'constructor', 'a[01]', '1', '0', 'a[b', 'a]b', 'a[[b]]', 'a%5Bb%5D', 'a%5b%5D', '', 'a.b', 'é', 'a+b', '%zz', 'x[y][z][w]', 'a[-1]', 'a[1e1]', 'a[100]', 'a[101]']);
  const value = () => random.pick(['', '1', 'x', 'a b', 'a+b', '%20', '%zz', '%C3%A9', '%E9', 'b', 'toString', '__proto__', 'é', '%', '%2', '=', ']=', '[]=', '&#65;', 'true', '0', '%2B', '😀', 'Łx%FF']);
  return random.many(1, 7, () => `${key()}${random.pick(['=', '=', '=', '=', ''])}${value()}`).join(random.pick(['&', '&', '&', '&&']));
};
const repeated = (random) => {
  const key = random.pick(['a', 'a[]', 'a[b]', 'a[0]', 'a[b][]']);
  const list = Array.from({ length: random.pick([99, 100, 101, 102, 130, 999, 1000, 1001]) }, (_, index) => `${key}=${index}`);
  for (const extra of random.many(0, 3, () => queryText(random))) {
    list.splice(random.int(0, list.length), 0, extra);
  }
  return list.join('&');
};
const deep = (random) => `a${'[b]'.repeat(random.int(29, 35))}=1${random.pick(['', '&c=2'])}`;

const unitList = (random) => [0, 1, 2, 3, 4, 5, 6, 7].map((index) => (random.chance(0.4) ? random.int(-3, 30) * (index === 7 ? 777 : 1) : 0));
const ZONE_POOL = [...'+-:0123456789/ ', 'utc', 'UTC', 'GMT', 'Etc/', '\u2212', 'EST', 'a'];

export const generators = {
  json: (random) => {
    const base = jsonValue(random, 3);
    return [random.chance(0.6) ? mutate(random, base, JSON_POOL) : base];
  },
  jsonBody: (random) => [random.chance(0.4) ? mutate(random, jsonValue(random, 2), JSON_POOL, 3) : word(random, 14, JSON_POOL)],
  stringify: (random) => [validJson(random)],
  stringifyPretty: (random) => [validJson(random)],
  urlencoded: (random) => [random.chance(0.02) ? repeated(random) : random.chance(0.02) ? deep(random) : random.chance(0.3) ? mutate(random, queryText(random), [...'&=[]%+ab01é'], 4) : queryText(random)],
  urlencodedLatin1: (random) => [queryText(random)],
  querystring: (random) => [random.chance(0.3) ? mutate(random, queryText(random), [...'&=[]%+ab01é😀Ł', '%F0', '%9F', '%e2%82'], 4) : queryText(random)],
  numberToString: (random) => [text(double(random))],
  toFixed: (random) => [text(double(random)), random.chance(0.4) ? 12 : random.int(0, 20)],
  round: (random) => [text(double(random))],
  decimalThousands: (random) => [random.chance(0.5) ? Math.floor(10 ** (random.next() * 19)) : random.pick([1, 10, 100]) * 1000 ** random.int(0, 5) + random.int(-3, 3)],
  toNumber: (random) => [random.pick([() => mutate(random, text(double(random)), [...'0123456789.eE+-xXobB _\u00A0\u0085\uFEFF', 'Infinity', 'NaN']), () => ` ${text(double(random))}\n`, () => `0x${word(random, 24, [...'0123456789abcdefABCDEF', ...'0123456789abcdefABCDEF', 'g'])}`, () => `0b${word(random, 90, ['0', '1'])}`, () => `0o${word(random, 30, [...'01234567'])}`, () => word(random)])()],
  parseFloat: (random) => [mutate(random, `${random.pick(['', ' ', '\u00A0'])}${text(double(random))}${word(random, 3)}`, [...'0123456789.eE+-x', 'Infinity'])],
  parseInt: (random) => [random.pick([() => mutate(random, text(double(random)), [...'0123456789.e+-xX ']), () => `${random.pick(['', '-', '+'])}0x${word(random, 24, [...'0123456789abcdefg'])}`, () => word(random)])()],
  parseIntDecimal: (random) => [random.pick([() => mutate(random, text(double(random)), [...'0123456789.e+-xX ']), () => word(random, 40, [...'0123456789'])])()],
  formatDecimal: (random) => [text(double(random)), random.pick([0, 0, 2, 2, 2, 3])],
  toLocaleString: (random) => [text(double(random))],
  formatCurrency: (random) => [text(random.chance(0.6) ? random.int(-1_000_000, 100_000_000) / random.pick([1, 100, 1000]) : random.chance(0.05) ? random.pick([Number.NaN, Infinity, -Infinity]) : double(random)), random.chance(0.5) ? random.pick(['usd', 'ſek', 'EUR', 'jpy', 'kwd', 'cad', 'xof', 'huf', 'clf', 'gbp']) : random.many(3, 3, () => random.pick(LETTERS)).join('')],
  currencyDigits: (random) => [word(random, 4, [...LETTERS, 'a', '1'])],
  parseDate: (random) => {
    const base = dateText(random);
    return [random.chance(0.45) ? mutate(random, base, DATE_POOL, 3) : base, random.pick(['UTC', 'UTC', 'America/New_York', 'Europe/Paris', 'Australia/Lord_Howe'])];
  },
  toIsoString: (random) => [random.chance(0.8) ? instant(random, 1900, 2100) : Math.floor((random.next() - 0.5) * 1.7e16)],
  toUtcString: (random) => [random.chance(0.8) ? instant(random, 1900, 2100) : Math.floor((random.next() - 0.5) * 1.7e16)],
  formatLong: (random) => [random.chance(0.9) ? instant(random, 1900, 2100) : instant(random, -500, 12_000)],
  formatLongWithTime: (random) => [random.chance(0.9) ? instant(random, 1900, 2100) : instant(random, -500, 12_000)],
  formatShortUtc: (random) => [random.chance(0.9) ? instant(random, 1900, 2100) : instant(random, -500, 12_000)],
  isValidIana: (random) => [random.chance(0.5) ? mutate(random, random.pick(ZONES), ZONE_POOL) : word(random, 6, ZONE_POOL)],
  isValidZone: (random) => [random.chance(0.5) ? mutate(random, random.pick(ZONES), ZONE_POOL) : word(random, 5, ZONE_POOL)],
  zoneOffset: (random) => {
    const zone = random.pick([...ZONES, 'UTC+3', 'utc-11:30', 'GMT']);
    return [zone, zone.toLowerCase().startsWith('utc') || zone === 'GMT' ? instant(random) : nearTransition(random, zone)];
  },
  dateTimePlus: (random) => {
    const zone = random.pick(ZONES);
    return [nearTransition(random, zone), zone, ...unitList(random)];
  },
  dateTimeMinus: (random) => {
    const zone = random.pick(ZONES);
    return [nearTransition(random, zone), zone, ...unitList(random)];
  },
  dateTimeFromCivil: (random) => {
    const zone = random.pick(ZONES);
    const at = new Date(nearTransition(random, zone) + random.int(-12, 14) * 3_600_000);
    return [zone, instant(random, 2024, 2030), at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate(), at.getUTCHours(), at.getUTCMinutes()];
  },
  durationMillis: (random) => unitList(random),
  durationToHuman: (random) => [random.chance(0.5) ? random.int(0, 4_000_000) * 1000 : Math.floor(10 ** (random.next() * 15))],
  length: (random) => [word(random, 20)],
  slice: (random) => [word(random, 12), random.int(-14, 14), random.chance(0.3) ? '' : random.int(-14, 14)],
  substring: (random) => [word(random, 12), random.int(0, 14), random.int(0, 14)],
  trim: (random) => [word(random, 6, [...'\t\n\v\f\r \u0085\u00A0\u1680\u180E\u2000\u200A\u200B\u2028\u2029\u202F\u205F\u3000\uFEFFab'])],
  toUpperCase: (random) => [random.chance(0.5) ? word(random, 10, [...'aßΣσςİıſŁǅŉΐﬁ. \u0345\u0301\u00AD\'']) : String.fromCodePoint(...random.many(1, 4, () => random.pick([random.int(0, 0xd7ff), random.int(0xe000, 0x1ffff), random.int(0x1df40, 0x1df95)])))],
  toLowerCase: (random) => [random.chance(0.5) ? word(random, 10, [...'AßΣσςİIſŁǅŉΐﬁ. \u0345\u0301\u00AD\'']) : String.fromCodePoint(...random.many(1, 4, () => random.pick([random.int(0, 0xd7ff), random.int(0xe000, 0x1ffff), random.int(0x1df40, 0x1df95)])))],
  localeCompare: (random) => {
    const pool = random.chance(0.6) ? [...'abzABZ0129 _-.,:;!?@#$%&*()+=/|<>{}[]~^`\'"\\'] : random.chance(0.5) ? TEXT : [...'aàáâAÀæÆeéèoöœsßşzžñnlłøåωΩяа中日ａあア가\u0301\u0308\u0327\u200D\u00AD', String.fromCodePoint(random.int(0xa0, 0xd7ff)), String.fromCodePoint(random.int(0xe000, 0x323af)), String.fromCodePoint(random.int(0x4e00, 0x9fff)), ...'简体汉字纪录备份'];
    const left = word(random, 6, pool);
    return [left, random.chance(0.6) ? mutate(random, left, pool, 1) : word(random, 6, pool)];
  },
  localeRegion: (random) => [word(random, 6, [...'ABCUSuk019', 'é'])],
  regionName: (random) => [word(random, 3, [...'ABCUSuk019', 'é'])],
  encodeUriComponent: (random) => [word(random, 12)],
  decodeUriComponent: (random) => [word(random, 8, [...'%aAfF09é', '%20', '%c3', '%A9', '%F0%9F%98%80', '%ED%A0%80', '%C0%80'])],
  encodeUrl: (random) => [word(random, 12, [...URL_POOL, '%', '%a', '%%', '%4'])],
  url: (random) => [random.chance(0.25) ? HOSTS(random) : random.chance(0.7) ? mutate(random, random.pick(URLS), URL_POOL, 3) : word(random, 8, URL_POOL)],
  urlJoin: (random) => [random.pick(URLS), random.chance(0.5) ? word(random, 6, URL_POOL) : mutate(random, random.pick(['/login/invite', '../x', '?q=1', '#h', '//host/p', 'a/b', '/dashboard/billing', '///x', '/.//x', 'C|/a', 'http:x', 'file:a']), URL_POOL)],
  urlSetSearchParam: (random) => [random.pick(URLS), random.pick(['a', 'code', 'x', 'token', 'ü', '']), word(random)],
  urlSetParts: (random) => [random.pick(URLS), word(random, 5, URL_POOL), word(random, 8), word(random, 6, URL_POOL), random.pick(['', '?', '?a=b c', "x='1'", 'é#?', word(random, 6, URL_POOL)])],
  searchParams: (random) => [random.chance(0.5) ? queryText(random) : word(random, 12, URL_POOL)],
  base64Decode: (random) => [word(random, 14, [...'abcXYZ0189+/-_= \n', ...'QWJj', '=', 'é', '%', 'Ł', '😀'])],
  base64UrlDecode: (random) => [word(random, 14, [...'abcXYZ0189+/-_= \n', ...'QWJj', '=', 'é', '%', 'Ł', '😀'])],
  base64Encode: (random) => [Buffer.from(random.many(0, 9, () => random.int(0, 255))).toString('hex')],
  base64UrlEncode: (random) => [Buffer.from(random.many(0, 9, () => random.int(0, 255))).toString('hex')],
  cronParse: (random) => [random.chance(0.7) ? mutate(random, cronSource(random), CRON_POOL, 3) : word(random, 9, CRON_POOL)],
  cronNext: (random) => {
    const zone = random.pick([...ZONES, 'UTC+3', 'utc-11:30']);
    const start = /^utc/i.test(zone) ? instant(random, 2015, 2036) : nearTransition(random, zone);
    const source = random.chance(0.6) ? cronSource(random) : `${random.pick([0, 1, 15, 29, 30, 31, 45, 59])} ${random.int(0, 4)} * * *`;
    return [source, zone, start, start + random.int(-400, 400) * 86_400_000];
  },
  cookies: (random) => [word(random, 14, [...'ab=;; \t"%é,', '; ', '=', 'a=1', '%20', '%F0%9F%98%80', '%zz', '__proto__', '\u00A0'])],
};
