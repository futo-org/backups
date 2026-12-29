const SCHEMA = {
  LogsRequest: { 1: ['resourceLogs', 'ResourceLogs'] },
  ResourceLogs: { 1: ['resource', 'Resource'], 2: ['scopeLogs', 'ScopeLogs'], 3: ['schemaUrl', 'string'] },
  ScopeLogs: { 1: ['scope', 'Scope'], 2: ['\nlogRecord', 'LogRecord'], 3: ['schemaUrl', 'string'] },
  LogRecord: {
    1: ['time', 'time'],
    2: ['severity', 'int'],
    3: ['severityText', 'string'],
    5: ['body', 'AnyValue'],
    6: ['attribute', 'KeyValue'],
    7: ['dropped', 'int'],
    8: ['flags', 'int'],
    9: ['traceId', 'string'],
    10: ['spanId', 'string'],
    11: ['observed', 'time'],
    12: ['eventName', 'string'],
  },
  MetricsRequest: { 1: ['resourceMetrics', 'ResourceMetrics'] },
  ResourceMetrics: { 1: ['resource', 'Resource'], 2: ['scopeMetrics', 'ScopeMetrics'], 3: ['schemaUrl', 'string'] },
  ScopeMetrics: { 1: ['scope', 'Scope'], 2: ['\nmetric', 'Metric'], 3: ['schemaUrl', 'string'] },
  Metric: {
    1: ['name', 'string'],
    2: ['description', 'string'],
    3: ['unit', 'string'],
    5: ['gauge', 'Points'],
    7: ['sum', 'Points'],
    9: ['histogram', 'HistogramPoints'],
  },
  Points: { 1: ['\n  point', 'Point'], 2: ['temporality', 'int'], 3: ['monotonic', 'int'] },
  Point: {
    2: ['start', 'time'],
    3: ['time', 'time'],
    4: ['double', 'double'],
    6: ['int', 'fixed'],
    7: ['attribute', 'KeyValue'],
    8: ['flags', 'int'],
  },
  HistogramPoints: { 1: ['\n  point', 'HistogramPoint'], 2: ['temporality', 'int'] },
  HistogramPoint: {
    2: ['start', 'time'],
    3: ['time', 'time'],
    4: ['count', 'fixed'],
    5: ['sum', 'double'],
    6: ['counts', 'fixeds'],
    7: ['bounds', 'doubles'],
    9: ['attribute', 'KeyValue'],
    11: ['min', 'double'],
    12: ['max', 'double'],
  },
  Resource: { 1: ['attribute', 'KeyValue'], 2: ['dropped', 'int'] },
  Scope: { 1: ['name', 'string'], 2: ['version', 'string'] },
  KeyValue: { 1: ['key', 'string'], 2: ['value', 'AnyValue'] },
  AnyValue: {
    1: ['string', 'string'],
    2: ['bool', 'int'],
    3: ['int', 'int'],
    4: ['double', 'double'],
    5: ['array', 'Array'],
    6: ['map', 'Map'],
    7: ['bytes', 'string'],
  },
  Array: { 1: ['item', 'AnyValue'] },
  Map: { 1: ['entry', 'KeyValue'] },
};

const VOLATILE = new Set([
  'host.name',
  'host.arch',
  'host.id',
  'service.instance.id',
  'process.pid',
  'process.executable.name',
  'process.executable.path',
  'process.command_args',
  'process.owner',
  'os.version',
  'os.type',
  'duration_ms',
  'timestamp',
]);
const RUNTIME_ONLY = /^process\.(runtime\..*|command)$/;
const UUID = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;

export const stripFrames = (text) => text.replaceAll(/\n +at [^\n]*/g, '');

const fields = function* (bytes) {
  let offset = 0;
  const varint = () => {
    let value = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const byte = bytes[offset++];
      value |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) {
        return value;
      }
    }
  };
  while (offset < bytes.length) {
    const tag = Number(varint());
    const wire = tag & 7;
    if (wire === 0) {
      yield [tag >> 3, varint()];
      continue;
    }
    const length = wire === 1 ? 8 : Number(varint());
    yield [tag >> 3, bytes.subarray(offset, offset + length)];
    offset += length;
  }
};

const chunks = (bytes) =>
  Array.from({ length: bytes.length / 8 }, (_, index) => bytes.subarray(index * 8, index * 8 + 8));

const renderScalar = (kind, value, renderTime) => {
  switch (kind) {
    case 'int':
      return String(BigInt.asIntN(64, value));
    case 'string': {
      const text = stripFrames(value.toString('utf8'));
      return UUID.test(text) ? 'UUID' : JSON.stringify(text);
    }
    case 'time':
      return renderTime(value.readBigUInt64LE());
    case 'fixed':
      return String(value.readBigUInt64LE());
    case 'double':
      return String(value.readDoubleLE());
    case 'fixeds':
      return chunks(value)
        .map((chunk) => renderScalar('fixed', chunk))
        .join(',');
    case 'doubles':
      return chunks(value)
        .map((chunk) => renderScalar('double', chunk))
        .join(',');
  }
};

export const render = (bytes, type, renderTime) => {
  if (type === 'KeyValue') {
    const [[, key], [, value]] = [...fields(bytes)];
    const name = key.toString('utf8');
    if (RUNTIME_ONLY.test(name)) {
      return '';
    }
    if (VOLATILE.has(name)) {
      const kind = SCHEMA.AnyValue[[...fields(value)][0][0]][0];
      return `${JSON.stringify(name)} ${kind}:*`;
    }
  }
  return [...fields(bytes)]
    .map(([number, value]) => {
      const [name, kind] = SCHEMA[type][number];
      if (!SCHEMA[kind]) {
        return `${name}:${renderScalar(kind, value, renderTime)}`;
      }
      const body = render(value, kind, renderTime);
      return body === '' && kind === 'KeyValue' ? undefined : `${name}{${body}}`;
    })
    .filter((part) => part !== undefined)
    .join(' ');
};
