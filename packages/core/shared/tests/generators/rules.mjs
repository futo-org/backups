import { createRandom, fromPackages, outcome, writeFixture } from './support.mjs';

const { featureFlagDefs, stagesGranting, testingGroupGrants, resolveFeatures } =
  await fromPackages('common/dist/features.js');
const connections = await fromPackages('common/dist/connections.js');
const { storageGrantMessage, isStorageUpgrade } = await fromPackages('common/dist/storageGrant.js');
const { isoDatetimeToDate, singleLineText } = await fromPackages('common/dist/validation.js');
const constants = await fromPackages('common/dist/constants.js');
const { evaluateConnectionsMath } = await fromPackages('yucca-sdk/orchestration-api/dist/utils/connectionsMath.js');
const { escapeGlob } = await fromPackages('yucca-sdk/orchestration-api/dist/utils/exclude.js');
const { ConfigRepository } = await fromPackages('yucca-sdk/orchestration-api/dist/repositories/config.repository.js');
const { createPathRedactor } = await fromPackages('yucca-sdk/orchestration-api/dist/utils/supportRedaction.js');

const random = createRandom(20_261_228);
const { below, chance, pick, times } = random;

const flags = featureFlagDefs();
const stages = ['experimental', 'beta', 'ga', 'retired', '', 'GA'];
const overrideKeys = [
  ...flags.map(({ key }) => key),
  'unknown',
  'toString',
  'constructor',
  'hasOwnProperty',
  '__proto__',
];
const randomGroup = () => ({
  stage: chance(0.4) ? null : pick(stages),
  flags: times(3, () => pick(overrideKeys)),
});
writeFixture('features.json', {
  flags,
  stages: stages.map((stage) => [stage, stagesGranting(stage)]),
  resolved: Array.from({ length: 70 }, () => {
    const overrides = times(4, () => ({ flag: pick(overrideKeys), value: chance(0.5) }));
    const groups = times(3, randomGroup);
    return [overrides, groups, resolveFeatures(overrides, groups)];
  }),
  grants: Array.from({ length: 60 }, () => {
    const [group, flag] = [randomGroup(), pick(flags)];
    return [group, flag.key, testingGroupGrants(group, flag)];
  }),
});

const types = [...connections.ConnectionTypes, 'unknown', '', 'Immich'];
const sizes = [0, -0, 1, 999_999, 1_000_000, 1_000_001, 2 ** 53, 1.5, 1e300];
writeFixture('connections.json', {
  types: connections.ConnectionTypes,
  known: types.map((type) => [
    type,
    connections.isConnectionType(type),
    connections.connectionTypeFlag(type) ?? null,
    connections.connectionTypeInfo(type) ?? null,
  ]),
  billable: types.flatMap((type) =>
    sizes.flatMap((size) =>
      [0, 1, 3, 1e7].map((count) => [type, size, count, connections.billableBytes(type, size, count)]),
    ),
  ),
});

const amounts = [null, 0, 1, 1.5, 0.0005, 1.0005, 2.675, 999, 1000, 1234.5678, 1e6, 1e15, 1e21, 123_456_789.125, -5];
const dates = [
  null,
  0,
  -1,
  1_798_000_000_000,
  1_735_689_599_999,
  253_402_300_800_000,
  -62_198_755_200_000,
  951_782_400_000,
];
const grant = () => ({
  freeGigabytes: pick(amounts),
  requiresSubscription: chance(0.5),
  keepMinimum: chance(0.4),
  endsAt: pick(dates),
});
const withDate = (value) => ({ ...value, endsAt: value.endsAt === null ? null : new Date(value.endsAt) });
const terms = () => {
  const { freeGigabytes, requiresSubscription, keepMinimum, endsAt } = grant();
  return {
    freeGigabytes: pick([freeGigabytes, 1, 2]),
    requiresSubscription: chance(0.1) ? null : requiresSubscription,
    keepMinimum: chance(0.1) ? null : keepMinimum,
    endsAt: pick([endsAt, null, 0]),
  };
};
const message = (template, value, familyMember) => [
  template,
  value,
  familyMember,
  storageGrantMessage(template, withDate(value), familyMember),
];
const credit = (freeGigabytes, endsAt) => ({
  isCredit: true,
  freeGigabytes,
  requiresSubscription: false,
  keepMinimum: false,
  endsAt,
});
const creditAmounts = [0, 1, 499, 499.5, 500, 999.5, 1000, 1500, 12_000, 9_007_000, 9_007_199];
writeFixture('storage-grant.json', {
  messages: Array.from({ length: 50 }, () => message(pick(['generic', 'thank_you']), grant(), chance(0.3))),
  credits: [...amounts, ...creditAmounts].flatMap((freeGigabytes, index) => [
    message('generic', credit(freeGigabytes, null), index % 2 === 0),
    message('thank_you', credit(freeGigabytes, dates[index % dates.length]), index % 3 === 0),
  ]),
  upgrades: Array.from({ length: 90 }, () => {
    const [current, next] = [terms(), terms()];
    return [current, next, isStorageUpgrade(withDate(current), withDate(next))];
  }),
});

const isoSeeds = [
  '2026-12-28T10:11:12Z',
  '2026-12-28T10:11Z',
  '2026-12-28T10:11:12.1Z',
  '2026-12-28T10:11:12.123456789Z',
  '2024-02-29T23:59:59.999+05:30',
  '2023-02-29T00:00:00Z',
  '2000-02-29T00:00:00Z',
  '1900-02-29T00:00:00Z',
  '0000-01-01T00:00:00Z',
  '9999-12-31T23:59:59-23:59',
  '2026-04-31T00:00:00Z',
  '2026-12-28T24:00:00Z',
  '2026-12-28T10:11:60Z',
  '2026-12-28T10:11:12+24:00',
  '2026-12-28T10:11:12+0530',
  '2026-12-28T10:11:12+05',
  '2026-12-28T10:11:12-00:00',
  '2026-12-28T10:11:12',
  '2026-12-28',
  '2026-12-28T10:11:12z',
  '2026-12-28t10:11:12Z',
  ' 2026-12-28T10:11:12Z',
  '2026-12-28T10:11:12Z\n',
  '2026-12-28T10:11:12.Z',
  '2026-12-28T10:11:12,5Z',
  '+002026-12-28T10:11:12Z',
  '',
];
const longFractions = ['0123456789', '000000000123456', '0000000000', '00123456789012', '012345678', '99999999999'].map(
  (fraction) => `2026-12-28T10:11:12.${fraction}+01:00`,
);
const mutate = (text, alphabet) => {
  const at = below(text.length + 1);
  return pick([
    () => text.slice(0, at) + text.slice(at + 1),
    () => text.slice(0, at) + pick(alphabet) + text.slice(at),
    () => text.slice(0, at) + pick(alphabet) + text.slice(at + 1),
  ])().toWellFormed();
};
const isoTexts = [
  ...isoSeeds,
  ...Array.from({ length: 700 }, () => mutate(pick(isoSeeds), [...'0123456789:-+.TZ '])),
  ...longFractions,
];
const lines = [
  'plain',
  '  padded\t',
  'a\nb',
  'a\u0000',
  '\u007F',
  'a\u0085b',
  '\u0085edge\u0085',
  '\uFEFFbom\uFEFF',
  'a\u200Bb',
  'a\u2028b',
  '\u2028a',
  'a\u00ADb',
  '',
  ' ',
  '\u001Fa',
  'a\u009F',
  'é漢😀',
];
const firstIssue = (result) => (result.success ? { ok: result.data } : { message: result.error.issues[0].message });
writeFixture('validation.json', {
  dates: isoTexts.map((text) => {
    const result = isoDatetimeToDate.safeDecode(text);
    return [text, result.success ? result.data.getTime() : null];
  }),
  lines: lines.map((text) => [text, firstIssue(singleLineText.safeParse(text))]),
});

const symbols = [...'+-*/(),', ' ', '\t', '\u00A0', '\uFEFF', '\u0085', 'x', '1', '😀', '.', '|'];
const expression = (depth) => {
  if (depth === 0 || chance(0.25)) {
    return pick(['cores', `${below(20)}`, `${below(2000)}`, '0', '007', '9'.repeat(pick([1, 17, 40, 400]))]);
  }
  const inner = () => expression(depth - 1);
  const space = () => pick(['', '', ' ', '  ']);
  return pick([
    () => `${inner()}${space()}${pick([...'+-*/'])}${space()}${inner()}`,
    () => `(${inner()})`,
    () => `${pick(['min', 'max'])}(${inner()},${space()}${inner()})`,
  ])();
};
const fixedExpressions = [
  '',
  ' ',
  '16',
  'cores',
  '-4',
  '1.5',
  '()',
  '1 / 0',
  '0 / 0',
  '4)',
  '(4',
  'min(1)',
  'min(1,2,3)',
  'min 1, 2',
  'max',
  'max(',
  'max(1',
  'cores cores',
  '2 ** 3',
  'Cores',
  'coresmin(1,2)',
  '1 2',
  '1,2',
  ',',
  '4\u0085',
  '\uFEFF16\u3000',
  '1e3',
  '0 * (0 - 1)',
  'min(0, 0 * (0 - 1))',
  'max(0 * (0 - 1), 0)',
  '10 - 4 - 3',
  '100 / 10 / 5',
  '2 + 3 * 4',
  '7 / 2',
  'constructor',
  'é',
  '１',
];
const expressions = [
  ...fixedExpressions,
  ...Array.from({ length: 550 }, () => expression(3)),
  ...Array.from({ length: 400 }, () => mutate(expression(2), symbols)),
];
const cores = [1, 2, 4, 7, 16, 64];
writeFixture(
  'connections-math.json',
  expressions.map((text, index) => {
    const count = cores[index % cores.length];
    const { ok, error } = outcome(() => evaluateConnectionsMath(text, count));
    return [text, count, error?.text ?? ok, Object.is(ok, -0)];
  }),
);

const deriveEncryptionKey = (masterKey, repositoryId) =>
  ConfigRepository.prototype.deriveEncryptionKey.call({}, `repository-${repositoryId}`, masterKey);
const hex = (length) => Array.from({ length }, () => pick([...'0123456789abcdefABCDEF'])).join('');
const masterKeys = [
  ...Array.from({ length: 20 }, () => hex(64)),
  '',
  'a',
  'abc',
  'zz',
  'abzz12',
  '00',
  hex(63),
  hex(62),
  hex(66),
  hex(128),
  hex(256),
  `${hex(10)} ${hex(10)}`,
  'é'.repeat(64),
];
writeFixture(
  'passwords.json',
  await Promise.all(
    masterKeys.map(async (masterKey, index) => {
      const repositoryId = pick(['0198f2f4-7a1c-7000-8000-000000000001', '', 'é漢😀', `${index}`]);
      const key = await deriveEncryptionKey(masterKey, repositoryId);
      return [masterKey, repositoryId, Buffer.from(key).toString('hex')];
    }),
  ),
);

const pathPieces = [
  '/',
  '\\',
  '*',
  '?',
  '[',
  ']',
  '{',
  '}',
  ',',
  '!',
  ' ',
  'a',
  'Photos',
  '.jpg',
  '.',
  '..',
  '...',
  'é',
  'e\u0301',
  '*\u0301',
  '[\u20DD',
  '漢',
  '😀',
  '👩‍👩‍👧',
  '\r\n',
  '\n',
  '"',
  "'",
  ': ',
  ':',
  'C:\\',
  'z:/',
  '\\\\server\\share',
  '.verylongext',
  '.tar.gz',
  '\u200D',
  '=',
  '(',
  '\t',
  '\u0085',
  '\u00A0',
  '\uFEFF',
  '&',
  '<',
  '+',
  '`',
  '\u007F',
  '\u0001',
];
const text = (length) => Array.from({ length: 1 + below(length) }, () => pick(pathPieces)).join('');
const paths = ['', '/', ...Array.from({ length: 300 }, () => text(6))];
writeFixture(
  'exclude.json',
  paths.map((path) => [path, escapeGlob(path)]),
);

const redactionKey = Buffer.from('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', 'hex');
const embedded = () =>
  pick([
    () => text(8),
    () => `open ${text(4)}: permission denied`,
    () => `error on "/home/ann/${text(3)}": ${text(2)}`,
    () => `lstat /home/ann/${text(3)}: no such file: ${text(2)}: done`,
    () => `(/a/${text(2)}) /b/${text(2)}`,
    () => `rest:https://user:secret@host/${text(2)}`,
    () => `C:\\Users\\ann\\${text(3)}: denied`,
  ])();
const fields = [
  'item',
  'current_files',
  'path',
  'paths',
  'name',
  'target',
  'excludes',
  'message',
  'error',
  'x',
  '10',
  '2',
  '__proto__',
];
const scalar = () =>
  pick([null, true, false, 0, -0, 1.5, 1e21, 1e-7, 12_345_678_901_234_567_000, '', () => embedded(), () => text(4)]);
const node = (depth) => {
  const leaf = scalar();
  if (depth === 0 || chance(0.4)) {
    return typeof leaf === 'function' ? leaf() : leaf;
  }
  return chance(0.4)
    ? times(3, () => node(depth - 1))
    : Object.fromEntries(times(4, () => [pick(fields), node(depth - 1)]));
};
const jsonLine = () => {
  const value = node(3);
  const container = value !== null && typeof value === 'object' ? value : { message: value };
  return JSON.stringify(container, null, pick([0, 0, 1]));
};
const redactionLines = [
  '/',
  '//',
  '/..',
  '/x..',
  '/...',
  '/a/.hidden',
  '/a/b.',
  '/a/b.jpg/',
  '/a/b.jpg"',
  '/a/b.toolongext',
  '/a/b.1234567',
  '/a/b.12345678',
  '/: x',
  ' /a: b: c',
  'x/y',
  '[]',
  '{}',
  '[',
  '{',
  '{"a":1}x',
  '[1,]',
  '["/a"]',
  '{"item":["a",{"item":"b","x":"c"}]}',
  '{"a":1,"a":"/b"}',
  '{"a":1.0,"b":1E5,"c":-0,"d":123456789012345678901234567890}',
  ' {"item":"/a"}',
  '[[["/a.jpg"]]]',
  String.raw`{"a":"\u002fa\u002eb \ud83d\ude00"}`,
  ...Array.from({ length: 240 }, embedded),
  ...Array.from({ length: 240 }, jsonLine),
];
const redact = createPathRedactor(redactionKey);
writeFixture('redaction.json', {
  key: redactionKey.toString('hex'),
  lines: redactionLines.map((line) => [line, redact(line)]),
});

writeFixture('constants.json', constants);
