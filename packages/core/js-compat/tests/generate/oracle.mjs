import { createRequire } from 'node:module';
import { join } from 'node:path';
import querystring from 'node:querystring';
import { Readable } from 'node:stream';
import { localZone } from './zone-names.mjs';

const repository = join(import.meta.dirname, '../../../../..');
const fromApi = createRequire(join(repository, 'packages/yucca-api/package.json'));
const fromExpress = createRequire(createRequire(fromApi.resolve('@nestjs/platform-express')).resolve('express'));
const cronPath = fromApi.resolve('cron');
const { CronTime } = fromApi('cron');
const cronLuxon = createRequire(cronPath)('luxon');
const luxon = fromApi('luxon');
const cookie = fromApi('cookie');
const bodyParser = fromExpress('body-parser');
const encodeUrl = createRequire(fromExpress.resolve('send'))('encodeurl');

export const show = (value) => {
  if (value === null || typeof value === 'boolean') {
    return String(value);
  }
  if (typeof value === 'number') {
    return Object.is(value, -0) ? '-0' : String(value);
  }
  if (typeof value === 'string') {
    return JSON.stringify(value.toWellFormed());
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => show(item)).join(',')}]`;
  }
  const entries = Object.keys(value).map((key) => `${JSON.stringify(key.toWellFormed())}:${show(value[key])}`);
  return `{${entries.join(',')}}`;
};

const withoutLoneSurrogates = (json) =>
  json.replaceAll(/\\(?:u(d[89a-f][0-9a-f]{2})|.)/g, (escape, surrogate) => (surrogate ? '\uFFFD' : escape));

const parseBody = (middleware, type, body) => {
  const bytes = Buffer.from(body);
  const request = Object.assign(Readable.from(bytes.length > 0 ? [bytes] : []), {
    headers: { 'content-type': type, 'content-length': String(bytes.length) },
  });
  return new Promise((resolve, reject) => {
    middleware(request, {}, (error) => (error ? reject(error) : resolve(show(request.body ?? {}))));
  });
};

const json = bodyParser.json({ limit: '10mb' });
const urlencoded = bodyParser.urlencoded({ extended: true, limit: '10mb' });
const number = (text) => (text === '-0' ? -0 : Number(text));
const date = (millis) => new Date(Number(millis));
const at = (millis, zone) => luxon.DateTime.fromMillis(Number(millis), { zone });
const decimal = new Map();
const formatDecimal = (value, digits) => {
  if (!decimal.has(digits)) {
    decimal.set(digits, new Intl.NumberFormat('en-US', { maximumFractionDigits: Number(digits) }));
  }
  return decimal.get(digits).format(value);
};
const currency = (code) => new Intl.NumberFormat('en-US', { style: 'currency', currency: code.toUpperCase() });
const regions = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
const long = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' });
const longWithTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' });
const parts = (url) =>
  [
    url.href,
    url.origin,
    url.protocol,
    url.username,
    url.password,
    url.host,
    url.hostname,
    url.port,
    url.pathname,
    url.search,
    url.hash,
  ].join('\n');
const units = (list) =>
  Object.fromEntries(
    ['years', 'months', 'weeks', 'days', 'hours', 'minutes', 'seconds', 'milliseconds'].map((unit, index) => [
      unit,
      Number(list[index]),
    ]),
  );
const withNow = (luxons, now, run) => {
  for (const { Settings } of luxons) {
    Settings.now = () => Number(now);
  }
  try {
    return run();
  } finally {
    for (const { Settings } of luxons) {
      Settings.now = () => Date.now();
    }
  }
};
const cronTimes = new Map();
const cronTime = (source, zone) => {
  const key = `${zone}\n${source}`;
  if (!cronTimes.has(key)) {
    cronTimes.clear();
    cronTimes.set(key, new CronTime(source, zone));
  }
  return cronTimes.get(key);
};

export const oracle = {
  json: (text) => show(JSON.parse(text)),
  jsonBody: (text) => parseBody(json, 'application/json', text),
  stringify: (text) => withoutLoneSurrogates(JSON.stringify(JSON.parse(text))),
  stringifyPretty: (text) => withoutLoneSurrogates(JSON.stringify(JSON.parse(text), null, 2)),
  urlencoded: (text) => parseBody(urlencoded, 'application/x-www-form-urlencoded', text),
  urlencodedLatin1: (text) => parseBody(urlencoded, 'application/x-www-form-urlencoded; charset=iso-8859-1', text),
  querystring: (text) => show(querystring.parse(text)),
  numberToString: (value) => String(number(value)),
  toFixed: (value, digits) => number(value).toFixed(Number(digits)),
  round: (value) => show(Math.round(number(value))),
  decimalThousands: (value) => show(Math.floor(Math.log10(number(value)) / 3)),
  toNumber: (text) => show(Number(text)),
  parseFloat: (text) => show(Number.parseFloat(text)),
  parseInt: (text) => show(Number.parseInt(text)),
  parseIntDecimal: (text) => show(Number.parseInt(text, 10)),
  formatDecimal: (value, digits) => formatDecimal(number(value), digits),
  toLocaleString: (value) => number(value).toLocaleString('en-GB'),
  formatCurrency: (value, code) => currency(code).format(number(value)),
  currencyDigits: (code) => String(currency(code).resolvedOptions().maximumFractionDigits),
  parseDate: (text, zone) => {
    process.env.TZ = zone;
    const result = String(Date.parse(text));
    process.env.TZ = 'UTC';
    return result;
  },
  toIsoString: (millis) => date(millis).toISOString(),
  toUtcString: (millis) => date(millis).toUTCString(),
  formatLong: (millis) => long.format(date(millis)),
  formatLongWithTime: (millis) => longWithTime.format(date(millis)),
  formatShortUtc: (millis) => luxon.DateTime.fromJSDate(date(millis)).toUTC().toFormat("d LLL yyyy, HH:mm 'UTC'"),
  isValidIana: (name) => String(luxon.IANAZone.isValidZone(name)),
  isValidZone: (name) => String(luxon.DateTime.fromObject({}, { zone: name }).isValid),
  zoneOffset: (name, millis) => String(at(millis, name).offset * 60_000),
  dateTimePlus: (millis, zone, ...list) => at(millis, zone).plus(units(list)).toISO(),
  dateTimeMinus: (millis, zone, ...list) => at(millis, zone).minus(units(list)).toISO(),
  dateTimeFromCivil: (zone, now, year, month, day, hour, minute) =>
    withNow([luxon], now, () =>
      luxon.DateTime.fromObject(
        { year: Number(year), month: Number(month), day: Number(day), hour: Number(hour), minute: Number(minute) },
        { zone },
      ).toISO(),
    ),
  durationMillis: (...list) => String(luxon.Duration.fromObject(units(list)).toMillis()),
  durationToHuman: (millis) => luxon.Duration.fromMillis(Number(millis)).rescale().toHuman({ unitDisplay: 'short' }),
  length: (text) => String(text.length),
  slice: (text, start, end) => text.slice(Number(start), end === '' ? undefined : Number(end)).toWellFormed(),
  substring: (text, start, end) => text.slice(Number(start), Math.max(Number(start), Number(end))).toWellFormed(),
  trim: (text) => text.trim(),
  toUpperCase: (text) => text.toUpperCase(),
  toLowerCase: (text) => text.toLowerCase(),
  localeCompare: (left, right) => String(Math.sign(left.localeCompare(right))),
  localeRegion: (code) => String(new Intl.Locale(`und-${code}`).region),
  regionName: (code) => String(regions.of(code)),
  encodeUriComponent: (text) => encodeURIComponent(text),
  decodeUriComponent: (text) => decodeURIComponent(text),
  encodeUrl: (text) => encodeUrl(text),
  url: (text) => parts(new URL(text)),
  urlJoin: (base, text) => parts(new URL(text, base)),
  urlSetSearchParam: (text, name, value) => {
    const url = new URL(text);
    url.searchParams.set(name, value);
    return url.href;
  },
  urlSetParts: (text, username, password, path, search) => {
    const url = new URL(text);
    url.username = username;
    url.password = password;
    url.pathname = path;
    url.search = search;
    return url.href;
  },
  urlSetHash: (text, hash) => {
    const url = new URL(text);
    url.hash = hash;
    return url.href;
  },
  localZone: (name) => String(localZone(name)),
  searchParams: (text) => {
    const params = new URLSearchParams(text);
    return `${show([...params])}\n${params}`;
  },
  base64Decode: (text) => Buffer.from(text, 'base64').toString('hex'),
  base64UrlDecode: (text) => Buffer.from(text, 'base64url').toString('hex'),
  base64Encode: (hex) => Buffer.from(hex, 'hex').toString('base64'),
  base64UrlEncode: (hex) => Buffer.from(hex, 'hex').toString('base64url'),
  cronParse: (source) => {
    new CronTime(source, 'UTC');
    return 'valid';
  },
  cronNext: (source, zone, start, now) =>
    withNow([cronLuxon], now, () => cronTime(source, zone).getNextDateFrom(date(start), zone).toJSDate().toISOString()),
  cookies: (header) => show(Object.entries(cookie.parse(header)).sort(([a], [b]) => (a < b ? -1 : 1))),
};

export const record = async (name, ...input) => {
  const values = input.map(String);
  try {
    return JSON.stringify([name, values, await oracle[name](...values)]);
  } catch (error) {
    if (error.status && !(error instanceof SyntaxError)) {
      return JSON.stringify([name, values, null, `Error: ${error.status} ${error.message}`]);
    }
    const kind = Object.getPrototypeOf(Object.getPrototypeOf(error)) === Error.prototype ? error.name : 'Error';
    return JSON.stringify([name, values, null, `${kind}: ${error.message.toWellFormed()}`]);
  }
};
