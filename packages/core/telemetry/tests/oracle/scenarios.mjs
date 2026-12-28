import { createRandom, date, error, number, undefinedValue } from './values.mjs';

const log = (level, ...args) => ({ op: 'log', level, args });
const sleep = (ms) => ({ op: 'sleep', ms });
const flush = { op: 'flush' };
const metric = (op, name, value, attributes, description) => ({ op, name, value, attributes, description });

const request = (overrides = {}) => ({
  method: 'POST',
  path: '/api/repository/0f0e/restic',
  headers: { 'x-sdk-version': '1.2.3', 'x-host-app': 'immich', 'x-host-version': '2.0.0' },
  ...overrides,
});
const handled = (rest) => ({
  op: 'request',
  request: request(),
  handler: 'RepositoryController',
  method: 'create',
  statusCode: 201,
  ...rest,
});

const databaseError = error('error', 'duplicate key value violates unique constraint "users_pkey"', {
  code: '23505',
  fields: {
    length: 201,
    severity: 'ERROR',
    detail: 'Key (id)=(1) already exists.',
    hint: undefinedValue,
    routine: '_bt_check_unique',
  },
});

const errors = [
  error('BackupError', 'custom', {
    cause: error('Error', 'multi\nline cause', { cause: error('RangeError', 'deep\nest') }),
  }),
  error('Error', 'plain failure'),
  error('Error', ''),
  error('Error', 'two\nlines'),
  error('TypeError', 'Cannot read "x"'),
  error('Error', 'outer', {
    cause: error('TypeError', 'middle', { cause: error('Error', 'inner', { code: 'ECONNREFUSED' }) }),
  }),
  error('Error', 'fetch failed', { code: 'UND_ERR', fields: { retriable: true, address: '127.0.0.1', port: 5432 } }),
  databaseError,
  error('BadRequestException', 'bad input', { http: true }),
  error('NotFoundException', undefined, { http: true }),
  error('UnauthorizedException', undefined, { http: true }),
  error('ServiceUnavailableException', 'later', {
    http: true,
    cause: error('Error', 'upstream', { code: 'ETIMEDOUT' }),
  }),
  error('InternalServerErrorException', 'broken', { http: true }),
  error('Error', 'with details', {
    fields: {
      details: { message: 'nested message', reason: 'r' },
      list: [1, { message: 'in list' }],
      when: date(1_700_000_000_123),
    },
  }),
];

const driverErrors = [
  error('PostgresError', 'duplicate key value violates unique constraint "users_pkey"', {
    fields: { severity_local: 'ERROR', severity: 'ERROR', code: '23505', detail: 'Key exists.', routine: 'check' },
  }),
  error('ZodError'),
  error('AbortError'),
  error('TimeoutError'),
  error('AbortedSleep'),
  error('FailedFetch'),
  error('RefusedAddresses'),
  error('RefusedConnection'),
  error('AggregateError', 'several', { errors: [error('Error', 'one', { code: 'E1' }), error('TypeError', 'two')] }),
  error('AggregateError', 'none', { errors: [] }),
  error('HttpException', 'upstream refused', { status: 422 }),
  error('HttpException', undefined, { status: 409, fields: { message: 'taken', extra: [1] } }),
  error('Error', 'request failed', { cause: error('TimeoutError') }),
  error('BadRequestException', 'bad', { http: true, cause: error('AbortError') }),
  error('Error', 'text status', { fields: { status: '422', retriable: null } }),
  error('Error', 'own properties', { fields: { name: 'Custom', cause: 'text', code: 7 } }),
];

const paced = (steps) =>
  [log('info', 'warm up'), sleep(500), ...steps].flatMap((step, index) =>
    index % 8 === 7 ? [step, sleep(20)] : [step],
  );

const loggerSteps = paced([
  log('info', 'plain message'),
  log('info', {}, 'empty fields'),
  log(
    'info',
    { a: 1, b: 'two', c: null, d: undefinedValue, e: [1, undefinedValue, null], f: { g: { h: [] } } },
    'fields',
  ),
  log('info', { a: 1 }),
  log('info', { msg: 'from fields' }),
  log('info', { msg: 'from fields' }, 'explicit'),
  log('info', { msg: 5 }),
  log('info', { msg: null, _msg: 'wide' }),
  log('info', { msg: { nested: true } }),
  log('debug', { dropped: true }, 'never printed'),
  log('warn', { level: 'custom', name: 'service', caller: 'here.ts:5' }, 'special keys'),
  log('warn', { type: 'Error', stack: 'Error: x\nsecond line' }, 'stack like'),
  log('error', { hostname: 'override', trace_id: 'abc', span_id: 'def', trace_flags: '01' }, 'reserved'),
  log('info', { '': 'empty key', 10: 'ten', 9: 'nine', z: 'z' }, 'key order'),
  log(
    'info',
    { nan: number('NaN'), infinity: number('Infinity'), zero: number('-0'), large: 1e21, big: 2 ** 60, small: 5e-324 },
    'numbers',
  ),
  log('info', { when: date(0), nested: { when: date(1_700_000_000_000) } }, 'dates'),
  log('info', { error: { message: 'inside', stack: 'Error: a\nb', code: 1 }, path: 'C:\\temp\\new' }, 'error object'),
  log('info', { error: errors[6], cause: errors[8] }, 'errors as fields'),
  ...errors.flatMap((failure) => [log('error', failure), log('error', { err: failure, id: 7 }, 'with context')]),
  log('error', errors[5], 'error and message'),
  log('error', { err: 'text' }, 'err text'),
]);

const requestSteps = paced([
  handled(),
  handled({ request: request({ headers: {} }) }),
  handled({ request: request({ headers: { 'x-request-id': 'req-1' }, method: 'GET' }), statusCode: 200 }),
  handled({ statusCode: 0 }),
  handled({ emissions: 3, statusCode: 200 }),
  handled({ emissions: 0 }),
  handled({ delay: 560 }),
  handled({ delay: 560, emissions: 2, context: [['addContext', 'customerId', 'c-1']] }),
  handled({
    context: [
      ['addContext', 'customerId', 'customer-1'],
      ['assignContext', { repositoryId: 'repo-1', outcome: 'overridden', nested: { list: [1, 2] } }],
      ['addContext', 'customerId', 'customer-2'],
      ['addContext', 'missing', undefinedValue],
    ],
  }),
  handled({ context: [['assignContext', { customerId: 12, repositoryId: null, status_code: 299, _msg: 'replaced' }]] }),
  handled({ context: [['assignContext', { duration_ms: 900 }]] }),
  handled({
    context: [
      ['addContext', 'error', { type: 'from context' }],
      ['setErrorCause', 'why'],
    ],
    error: errors[0],
  }),
  ...errors.map((failure) => handled({ error: failure })),
  ...errors.map((failure) =>
    handled({ context: [['setErrorCause', failure]], error: error('Error', 'wrapped', { fields: { status: 418 } }) }),
  ),
  ...errors.map((failure, index) => ({
    op: 'rejection',
    request: request(
      index % 2 === 0
        ? { route: { path: '/repository/:id/restic' } }
        : { method: 'GET', headers: { 'x-request-id': `r${index}` } },
    ),
    context: index % 3 === 0 ? [['addContext', 'customerId', 'c-9']] : undefined,
    error: failure,
  })),
]);

const driverErrorSteps = (failures) =>
  paced(
    failures.flatMap((failure, index) => [
      log('error', failure, ...(index % 2 === 0 ? [] : ['with a message'])),
      log('warn', { error: failure }, 'as a field'),
      handled({ error: failure, emissions: 1 + (index % 2) }),
      { op: 'rejection', request: request({ headers: {} }), error: failure },
    ]),
  );

const reservedSteps = paced([
  ...[number('NaN'), number('Infinity'), undefinedValue, null, [], [[null]], ''].flatMap((value) => [
    log('info', { name: value, caller: value, pid: value }, 'identity'),
    log('info', { level: value }, 'level'),
  ]),
  ...[
    number('NaN'),
    1e300,
    -1.5,
    null,
    undefinedValue,
    [],
    [[]],
    ['12'],
    [1, 2],
    '',
    '12',
    'soon',
    { a: 1 },
    date(0),
  ].map((time) => log('info', { time }, 'time')),
  log('info', { error: { stack: 'a\u2028b' }, err: { stack: 'a\r\nb' } }, 'separators'),
]);

const metricSteps = [
  metric('counter', 'requests', 1, { status: 200, handler: 'A.b' }, 'Requests served'),
  metric('counter', 'requests', 2, { handler: 'A.b', status: 200 }, 'Requests served'),
  metric('counter', 'requests', 1, { handler: 'A.b', status: '200' }, 'Requests served'),
  metric('counter', 'requests', -5, { handler: 'negative' }),
  metric('counter', 'requests', 0.25, {}),
  metric('gauge', 'storage', 10.5, { customer: 'a' }, 'Bytes stored'),
  metric('gauge', 'storage', -3, { customer: 'b' }),
  metric('gauge', 'storage', 11, { customer: 'a' }, 'other description'),
  metric('gauge', 'typed', 1, {
    text: '',
    flag: true,
    ratio: 0.5,
    large: 2 ** 40,
    negative: -7,
    list: ['a', 'b'],
    none: null,
    gone: undefinedValue,
  }),
  metric('gauge', 'without attributes', 1e300, undefinedValue),
  metric('histogram', 'latency', 3, { route: 'x' }, 'Latency'),
  metric('histogram', 'latency', 0, { route: 'x' }),
  metric('histogram', 'latency', 10_000.5, { route: 'x' }),
  metric('histogram', 'latency', 250, { route: 'y' }),
  flush,
  flush,
  metric('counter', 'requests', 4, { status: 200, handler: 'A.b' }),
  metric('gauge', 'storage', 7, { customer: 'c' }),
  metric('histogram', 'latency', 77, { route: 'x' }),
  flush,
];

const timingSteps = [
  metric('counter', 'first', 1, { a: 1 }),
  sleep(20),
  metric('gauge', 'second', 1, { a: 1 }),
  sleep(20),
  metric('counter', 'first', 1, { a: 2 }),
  sleep(20),
  flush,
  sleep(20),
  metric('counter', 'first', 1, { a: 1 }),
  sleep(20),
  metric('histogram', 'third', 1, {}),
  sleep(20),
  metric('gauge', 'second', 2, { a: 1 }),
  sleep(20),
  flush,
  sleep(20),
  metric('gauge', 'second', 2, { a: 3 }),
  sleep(20),
];

const randomSteps = (seed, count) => {
  const random = createRandom(seed);
  return Array.from({ length: count }, () => {
    const fields = random.object(3);
    const message = random.pick([undefined, 'message', 'a "quoted" message', 'multi\nline', 'emoji 🎉']);
    return log(random.pick(['info', 'warn', 'error']), fields, ...(message ? [message] : []));
  });
};

const randomMetrics = (seed, count) => {
  const random = createRandom(seed);
  const attributes = () =>
    Object.fromEntries(
      ['a', 'b', '1', 'customerId']
        .filter(() => random.next() < 0.5)
        .map((key) => [key, random.pick(['x', 'y', 1, 2.5, true, null])]),
    );
  return Array.from({ length: count }, () => {
    if (random.next() < 0.05) {
      return flush;
    }
    const kind = random.pick(['counter', 'gauge', 'histogram']);
    return metric(
      kind,
      `${kind}.${random.pick(['one', 'two'])}`,
      random.pick([0, 1, 5, 0.1, 0.2, 9.99, 750, 123_456_789.5, 1e15]),
      attributes(),
    );
  });
};

const production = { NODE_ENV: 'production' };
const wide = Object.fromEntries(Array.from({ length: 140 }, (_, index) => [`key${index}`, index]));
const one = [log('info', { a: 1 }, 'one'), metric('gauge', 'one', 1, {}), flush];
const failing = (logs, metrics = []) => ({ logs, metrics });

export const scenarios = [
  { name: 'logger-production', env: production, steps: loggerSteps },
  { name: 'logger-development', env: {}, steps: loggerSteps },
  {
    name: 'logger-development-color',
    env: { FORCE_COLOR: '1' },
    steps: [...loggerSteps, ...paced(randomSteps(3, 30))],
  },
  { name: 'requests-production', env: { ...production, OTEL_SERVICE_NAME: 'yucca-api' }, steps: requestSteps },
  { name: 'requests-development', env: {}, steps: requestSteps },
  { name: 'requests-unsampled', env: { ...production, OTEL_SAMPLE_RATE: '0' }, steps: requestSteps.slice(0, 20) },
  { name: 'requests-unsampled-development', env: { OTEL_SAMPLE_RATE: '0' }, steps: requestSteps.slice(0, 3) },
  { name: 'metrics', env: production, steps: metricSteps },
  { name: 'metrics-random', env: production, steps: randomMetrics(11, 120) },
  { name: 'metrics-timing', env: production, timing: true, steps: timingSteps },
  {
    name: 'metrics-interval',
    env: { ...production, OTEL_METRICS_EXPORT_INTERVAL: '400' },
    steps: [metric('counter', 'tick', 1, {}), sleep(1000)],
  },
  {
    name: 'metrics-overflow',
    env: production,
    summary: true,
    steps: [
      { op: 'burst', name: 'wide', from: 0, to: 20_005 },
      flush,
      { op: 'burst', name: 'wide', from: 19_990, to: 20_020 },
      flush,
    ],
  },
  { name: 'random-production', env: production, steps: randomSteps(1, 150) },
  { name: 'random-development', env: {}, steps: paced(randomSteps(2, 60)) },
  {
    name: 'disabled',
    env: { ...production, OTEL_SDK_DISABLED: 'true' },
    steps: [...loggerSteps.slice(0, 3), ...metricSteps.slice(0, 8), flush],
  },
  { name: 'attribute-count', env: production, steps: [log('info', wide, 'wide')] },
  {
    name: 'attribute-limits',
    env: { ...production, OTEL_LOGRECORD_ATTRIBUTE_COUNT_LIMIT: '2', OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT: '4' },
    steps: [
      log(
        'info',
        { a: 'longer than four', b: ['longer than four', { deep: 'longer than four' }], c: 1 },
        'a long body is kept',
      ),
    ],
  },
  {
    name: 'attribute-zero-limits',
    env: {
      ...production,
      OTEL_LOGRECORD_ATTRIBUTE_COUNT_LIMIT: '0',
      OTEL_ATTRIBUTE_COUNT_LIMIT: '1',
      OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT: '0',
    },
    steps: [log('info', { a: 'longer than four', b: 1 }, 'limits')],
  },
  { name: 'driver-errors-production', env: production, steps: driverErrorSteps(driverErrors) },
  {
    name: 'driver-errors-development',
    env: {},
    steps: driverErrorSteps([driverErrors[1], driverErrors[2], driverErrors.at(-1)]),
  },
  { name: 'reserved-production', env: production, steps: reservedSteps },
  {
    name: 'reserved-development',
    env: {},
    steps: reservedSteps.filter(
      ({ args: [fields] = [] }) => !fields?.time && fields?.time !== '' && !Array.isArray(fields?.level),
    ),
  },
  { name: 'log-burst', env: production, summary: true, steps: [{ op: 'logs', count: 3000 }] },
  {
    name: 'batch-size',
    env: production,
    summary: true,
    steps: Array.from({ length: 600 }, (_, index) => log('info', { index }, 'batched')),
  },
  {
    name: 'batch-delay',
    env: production,
    steps: [log('info', 'first'), sleep(2500), log('info', 'second'), sleep(3000), log('info', 'third')],
  },
  {
    name: 'headers',
    env: {
      ...production,
      OTEL_EXPORTER_OTLP_HEADERS: 'authorization=Bearer%20abc, x-shared=1,broken,x-empty=',
      OTEL_EXPORTER_OTLP_LOGS_HEADERS: 'x-shared=2,x-logs=l',
      OTEL_METRICS: '{origin}/metrics/path?query=1',
      OTEL_LOGGING: '{origin}/logs/%7Bpath%7D/',
    },
    steps: one,
  },
  {
    name: 'gzip',
    env: { ...production, OTEL_EXPORTER_OTLP_COMPRESSION: 'gzip', OTEL_EXPORTER_OTLP_METRICS_COMPRESSION: 'none' },
    steps: one,
  },
  {
    name: 'resource',
    env: {
      ...production,
      OTEL_SERVICE_NAME: 'named',
      OTEL_RESOURCE_ATTRIBUTES:
        'service.name=ignored, deployment.environment=pro%20d,service.instance.id=mine,host.arch=custom',
    },
    steps: one,
  },
  { name: 'resource-invalid', env: { ...production, OTEL_RESOURCE_ATTRIBUTES: 'good=1,bad' }, steps: one },
  {
    name: 'resource-detectors',
    env: { ...production, OTEL_NODE_RESOURCE_DETECTORS: 'os,env,serviceinstance', OTEL_RESOURCE_ATTRIBUTES: 'a=b' },
    steps: one,
  },
  { name: 'resource-none', env: { ...production, OTEL_NODE_RESOURCE_DETECTORS: 'none' }, steps: one },
  {
    name: 'retry-status',
    env: production,
    responses: failing([{ status: 503 }, { status: 429, headers: { 'retry-after': '1' } }], [{ status: 502 }]),
    steps: one,
  },
  {
    name: 'retry-exhausted',
    env: production,
    responses: failing(Array.from({ length: 10 }, () => ({ status: 503 }))),
    steps: [log('info', 'one')],
  },
  { name: 'retry-reset', env: production, responses: failing([{ reset: true }]), steps: one },
  {
    name: 'retry-too-late',
    env: { ...production, OTEL_LOG_LEVEL: 'error' },
    responses: failing([{ status: 503, headers: { 'retry-after': '60' } }]),
    steps: one,
  },
  {
    name: 'no-retry',
    env: { ...production, OTEL_LOG_LEVEL: 'error' },
    responses: failing([{ status: 400 }], [{ status: 500 }]),
    steps: one,
  },
  {
    name: 'status-299',
    env: { ...production, OTEL_LOG_LEVEL: 'error' },
    responses: failing([{ status: 299 }], [{ status: 204 }]),
    steps: one,
  },
  { name: 'no-retry-development', env: { OTEL_LOG_LEVEL: 'error' }, responses: failing([{ status: 404 }]), steps: one },
  {
    name: 'concurrency-limit',
    env: { OTEL_EXPORTER_OTLP_TIMEOUT: '500', OTEL_LOG_LEVEL: 'error' },
    responses: failing(Array.from({ length: 40 }, () => ({ hang: true }))),
    steps: Array.from({ length: 40 }, (_, index) => log('info', { index }, 'concurrent')),
  },
  {
    name: 'timeout',
    env: { ...production, OTEL_EXPORTER_OTLP_TIMEOUT: '300', OTEL_LOG_LEVEL: 'error' },
    responses: failing([{ hang: true }], [{ hang: true }]),
    steps: one,
  },
];

export const environments = [
  {},
  ...['development', 'production', 'test', 'provision', '', 'Production', 'staging'].map((NODE_ENV) => ({ NODE_ENV })),
  ...[
    'true',
    'TRUE',
    '1',
    'yes',
    'on',
    'y',
    'enabled',
    'false',
    '0',
    'no',
    'off',
    'n',
    'disabled',
    '',
    ' true',
    'maybe',
  ].map((OTEL_DEBUG) => ({ OTEL_DEBUG, OTEL_SDK_DISABLED: 'true' })),
  ...['0', '1', '0.5', '', ' ', '1.0000001', '-0.1', 'abc', '0x1', '1e-3', 'Infinity', '-Infinity', '1_0', '-0'].map(
    (OTEL_SAMPLE_RATE) => ({ OTEL_SAMPLE_RATE }),
  ),
  ...['1000', '1.5', '0', '-1', '', 'x', 'Infinity', '1e999'].map((OTEL_METRICS_EXPORT_INTERVAL) => ({
    OTEL_METRICS_EXPORT_INTERVAL,
  })),
  ...['', 'nope', 'http://', '/relative', 'https://collector.test/v1?x=1', 'ftp://host/x'].flatMap((url) => [
    { OTEL_METRICS: url },
    { OTEL_LOGGING: url },
    { OTEL_TRACING: url },
  ]),
  { NODE_ENV: 'x', OTEL_DEBUG: 'x', OTEL_SAMPLE_RATE: '2', OTEL_METRICS_EXPORT_INTERVAL: 'x' },
  { OTEL_METRICS: 'bad', OTEL_LOGGING: 'worse', OTEL_METRICS_EXPORT_INTERVAL: '0' },
];

const LEVELS = ['verbose', 'debug', 'log', 'warn', 'error', 'fatal'];
const everyLevel = LEVELS.map((level) => ({ level, context: 'Service', message: `${level} message` }));
const nestErrors = [...errors, ...driverErrors];
const nestCalls = [
  ...everyLevel,
  { level: 'log', message: 'no context' },
  { level: 'warn', context: '', message: 'empty context\nsecond line' },
  ...nestErrors.map((message) => ({ level: 'error', context: 'ExceptionsHandler', message })),
];
const nestParams = (seed, count) => {
  const random = createRandom(seed);
  return Array.from({ length: count }, () => ({
    level: random.pick(LEVELS),
    context: 'Params',
    message: 'params',
    params: { first: random.scalar(), ...random.object(4) },
  }));
};

export const nestScenarios = [
  { env: {}, calls: [...nestCalls, ...nestParams(5, 60)] },
  { env: { NO_COLOR: '1' }, calls: [...nestCalls, ...nestParams(6, 60)] },
  { env: { NO_COLOR: '' }, calls: everyLevel },
  ...[
    'warn',
    '>=debug',
    '>warn',
    '>fatal',
    'warn,error',
    'log',
    'LOG',
    ' error , log ',
    'debug,',
    'nope',
    '>=nope',
    '',
    'verbose,fatal',
    '>= warn',
  ].map((NEST_LOG_LEVEL) => ({ env: { NO_COLOR: '1', NEST_LOG_LEVEL }, calls: everyLevel })),
];

export const timeZones = [
  'UTC',
  '',
  'Etc/GMT-6',
  'Etc/GMT+11',
  'Asia/Kathmandu',
  'asia/kolkata',
  ':America/Phoenix',
  'Unknown/Zone',
];

const item = (digit, fields) => ({ id: `${String(digit).repeat(8)}-0000-4000-8000-000000000000`, ...fields });
const first = item(1, { name: 'first', price: 12.5, size: '9007199254740993', data: { a: [1, null, 'é'] } });
const second = item(2, { name: 'second' });
const send = (method, path, body, headers = { 'x-token': 'customer' }) => ({
  method,
  path,
  headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
  body: typeof body === 'string' || body === undefined ? body : JSON.stringify(body),
});

export const appScenario = {
  name: 'app',
  env: { ...production, OTEL_SERVICE_NAME: 'app', APP_REGION: 'eu' },
  schema: [
    'drop table if exists telemetry_app_items',
    `create table telemetry_app_items (
      id uuid primary key,
      name text not null constraint telemetry_app_items_name unique,
      price numeric,
      size bigint not null,
      data jsonb,
      "createdAt" timestamptz not null default '2026-01-02T03:04:05.678Z'
    )`,
  ],
  requests: [
    send('GET', '/api/items'),
    send('POST', '/api/items', first),
    send('POST', '/api/items', second, {
      'x-token': 'customer',
      'x-request-id': 'request-1',
      'x-sdk-version': '1.2.3',
      'x-host-app': 'immich',
      'x-host-version': '3.0',
    }),
    send('POST', '/api/items', item(3, { name: 'first' })),
    send('POST', '/api/items', item(4, {})),
    send('POST', '/api/items', item(4, { name: 'fourth', size: '9223372036854775808' })),
    send('GET', '/api/items?unused=1'),
    send('GET', `/api/items/${first.id}`),
    send('GET', `/api/items/${item(9).id}`),
    send('GET', '/api/items/not-a-uuid'),
    send('DELETE', '/api/items/not-a-uuid'),
    send('DELETE', `/api/items/${second.id}`),
    send('POST', '/api/items/replace', [item(5, { name: 'fifth' }), item(6, { name: 'fifth' })]),
    send('GET', '/api/items'),
    send('POST', '/api/items/replace', [item(5, { name: 'fifth' }), item(6, { name: 'sixth' })]),
    send('GET', '/api/items'),
    send('GET', '/api/items', undefined, {}),
    send('POST', '/api/items', '{"id": ', { 'x-token': 'customer', 'x-request-id': 'request-2' }),
    send('POST', '/api/relay', { é: [1.0, 1e21, null] }),
    send('GET', '/api/refused'),
    send('GET', '/api/cause'),
    send('GET', '/api/slow'),
    send('GET', '/api/environment'),
    send('GET', '/api/absent?token=1'),
    send('GET', '/elsewhere'),
  ],
};
