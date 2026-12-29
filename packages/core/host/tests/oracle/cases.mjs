import zlib from 'node:zlib';

const PLAIN = 'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok';
const latin1 = (bytes) => Buffer.from(bytes).toString('latin1');
const answer = (...parts) => ({ parts });
const ended = (...parts) => ({ parts, then: 'end' });
const reset = (...parts) => ({ parts, then: 'reset' });
const message = (status, headers = [], body = '') =>
  [`HTTP/1.1 ${status}`, ...headers, `Content-Length: ${Buffer.byteLength(body, 'latin1')}`, '', body].join('\r\n');
const encoded = (coding, bytes, status = '200 OK') =>
  answer(message(status, [`Content-Encoding: ${coding}`], latin1(bytes)));

// `{0}` and `{1}` stand for the ports of the servers of a case, `{closed}` for a port nobody listens on.
const get = (url = 'http://127.0.0.1:{0}/', rest = {}) => ({ method: 'GET', url, ...rest });
const one = (name, server, request = get()) => ({
  name,
  servers: [{ answers: [].concat(server) }],
  requests: [request],
});

const HEADERS = [
  [],
  [
    ['Accept', 'application/json'],
    ['User-Agent', 'mine'],
    ['Accept-Language', 'en'],
    ['Accept-Encoding', 'gzip'],
  ],
  [
    ['X-Mixed-Case', '  padded\t '],
    ['x-empty', ''],
    ['x-latin1', 'caf\u00e9 \u00ff'],
    ['x-tab', 'a\tb'],
  ],
  [
    ['X-Twice', '1'],
    ['x-twice', '2'],
    ['Cookie', 'a=1'],
    ['cookie', 'b=2'],
    ['Set-Cookie', 'c=3'],
    ['set-cookie', 'd=4'],
  ],
  [
    ['b', '2'],
    ['10', 'ten'],
    ['a', '1'],
    ['2', 'two'],
  ],
  [
    ['Host', 'example.com'],
    ['Origin', 'http://example.com'],
    ['Referer', 'http://example.com/a'],
  ],
  [
    ['Sec-Fetch-Mode', 'navigate'],
    ['Sec-Fetch-Site', 'none'],
    ['Date', 'x'],
    ['DNT', '1'],
    ['Via', 'v'],
  ],
  [['Range', 'bytes=0-1']],
  [
    ['Range', 'bytes=0-1'],
    ['Accept-Encoding', 'br'],
  ],
  [['If-None-Match', '"x"']],
  [
    ['If-Modified-Since', 'x'],
    ['Cache-Control', 'max-age=3'],
  ],
  [
    ['Pragma', 'x'],
    ['If-Range', 'x'],
  ],
  [['Connection', 'close']],
  [['Connection', 'keep-alive, X-Other']],
  [['Connection', 'a b']],
  [['Connection', '']],
  [['Keep-Alive', '1']],
  [['Transfer-Encoding', 'chunked']],
  [['Upgrade', 'x']],
  [['Expect', '100-continue']],
  [['TE', 'trailers']],
  [['Content-Length', '3']],
  [['Content-Length', '0']],
  [['Content-Length', 'x']],
  [['Content-Length', '']],
  [['Content-Type', 'text/x']],
  [['x', 'a\nb']],
  [['x', 'a\u0000b']],
  [['x', 'a\u0001b']],
  [['x', '\u0100']],
  [['caf\u00e9', '1']],
  [['\u0100', '1']],
  [['a b', '1']],
  [['', '1']],
  [['a:', '1']],
  [['x', '\u007f']],
  [
    ['Authorization', 'Bearer t'],
    ['Proxy-Authorization', 'p'],
  ],
];
const requests = HEADERS.map((headers) => ({
  ...one(`request headers ${JSON.stringify(headers)}`, answer(PLAIN)),
  requests: [get(undefined, { headers })],
}));
for (const headers of [
  [],
  [['Content-Type', 'a/b']],
  [['content-type', '']],
  [['Content-Length', '3']],
  [['Content-Length', '4']],
  [['Content-Length', '5']],
  [['Content-Length', '6']],
]) {
  requests.push(
    one(`post headers ${JSON.stringify(headers)}`, answer(PLAIN), {
      method: 'POST',
      url: 'http://127.0.0.1:{0}/a?b=c',
      headers,
      body: 'body\u00e9'.slice(0, 5),
    }),
  );
}
for (const method of [
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
  'get',
  'post',
  'delete',
  'patch',
  'query',
  'QUERY',
  'CONNECT',
  'TRACE',
  'track',
  'a b',
  '',
  'purge',
]) {
  requests.push(one(`method ${method}`, answer(PLAIN), get(undefined, { method })));
  requests.push(one(`method ${method} with a body`, answer(PLAIN), get(undefined, { method, body: '{"a":1}' })));
  requests.push(one(`method ${method} with an empty body`, answer(PLAIN), get(undefined, { method, body: '' })));
}
requests.push(
  one('binary body', answer(PLAIN), { method: 'PUT', url: 'http://127.0.0.1:{0}/', bytes: '\u0000\u00ff\u00fe' }),
);
requests.push(
  one('large body', answer(PLAIN), { method: 'POST', url: 'http://127.0.0.1:{0}/', body: 'x'.repeat(300_000) }),
);

const urls = [
  'http://127.0.0.1:{0}',
  'http://127.0.0.1:{0}/?',
  'http://127.0.0.1:{0}/a?#b',
  'http://127.0.0.1:{0}/a b?c d\'"<>#e f',
  'http://127.0.0.1:{0}/\u00e9?\u00e9#\u00e9',
  'HTTP://127.1:{0}/../a/./b/%2e%2e/c',
  ' http://127.0.0.1:{0}/\n',
  'http://localhost:{0}/',
  'http://LOCALHOST:{0}\\a',
  'http:127.0.0.1:{0}',
  'http://user@127.0.0.1:{0}/',
  'http://:pass@127.0.0.1:{0}/',
  '',
  '/relative',
  'http://',
  'http://a b/',
  'http://127.0.0.1:99999/',
  'ftp://127.0.0.1/',
  'file:///etc/hosts',
  'about:blank',
  'blob:nodedata:x',
  'mailto:x',
  'http://127.0.0.1:{closed}/',
  'http://127.0.0.1:1/',
  'http://127.0.0.1:6000/',
  'https://127.0.0.1:{closed}/',
  'http://localhost:{closed}/',
  'http://[::1]:{closed}/',
  'http://does-not-exist.invalid/',
  'https://does-not-exist.invalid:444/',
  'http://127.0.0.1:{0}/\u{1f600}',
].map((url) => one(`url ${url}`, answer(PLAIN), get(url)));

const split = (text, at) => [text.slice(0, at), text.slice(at)];
const chunked = (chunks, trailer = '') =>
  `HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n${chunks.map((chunk) => `${chunk.length.toString(16)}\r\n${chunk}\r\n`).join('')}0\r\n${trailer}\r\n`;
const responses = [
  one('split head', answer(...split(PLAIN, 3))),
  one('split status', answer(...split(PLAIN, 11))),
  one('split header', answer(...split(PLAIN, 24))),
  one('split end of head', answer(...split(PLAIN, 37))),
  one('split body', answer(...split(PLAIN, 39))),
  one('byte by byte', { parts: [...PLAIN], pause: 1 }),
  one('chunked', answer(chunked(['ab', 'c'.repeat(300)]))),
  one('chunked trailer', answer(chunked(['ab'], 'X-Trailer: 1\r\n'))),
  one('chunked byte by byte', { parts: [...chunked(['ab', 'cdefghijklmnop'], 'a: b\r\n')], pause: 1 }),
  one(
    'chunk extensions',
    answer('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2;a=b;c="d\\"e";f\r\nok\r\n0\r\n\r\n'),
  ),
  one('until close', ended('HTTP/1.1 200 OK\r\n\r\nbody')),
  one('until close 1.0', ended('HTTP/1.0 200 OK\r\n\r\nbo', 'dy')),
  one('until close reset', reset('HTTP/1.1 200 OK\r\n\r\nbody')),
  one('connection close', ended('HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 2\r\n\r\nok')),
  one('connection close truncated', ended('HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 5\r\n\r\nok')),
  one('connection close truncated reset', reset('HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 5\r\n\r\nok')),
  one('truncated', ended('HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nok')),
  one('truncated reset', reset('HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nok')),
  one('truncated chunk', ended('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nok')),
  one('truncated chunk list', ended('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nok\r\n')),
  one('no answer', ended()),
  one('no answer reset', reset()),
  one('half a head', ended('HTTP/1.1 200 OK\r\nContent-')),
  one('half a head reset', reset('HTTP/1.1 200 OK\r\nContent-')),
  { name: 'closed on connect', servers: [{ greeting: 'end' }], requests: [get()] },
  one('too long', answer(`${PLAIN}more`)),
  one('early hints', answer('HTTP/1.1 103 Early Hints\r\nLink: x\r\n\r\n', PLAIN)),
  one('continue', answer(`HTTP/1.1 100 Continue\r\n\r\n${PLAIN}`)),
  one('processing', answer(`HTTP/1.1 102 Processing\r\n\r\n${PLAIN}`)),
  one('switching', answer('HTTP/1.1 101 Switching Protocols\r\nConnection: upgrade\r\nUpgrade: x\r\n\r\n')),
  one('switching without upgrade', answer('HTTP/1.1 101 Switching Protocols\r\n\r\n')),
  one(
    'upgrade offered',
    answer('HTTP/1.1 200 OK\r\nConnection: upgrade\r\nUpgrade: h2\r\nContent-Length: 2\r\n\r\nok'),
  ),
  one('phrase', answer(message("418 I'm a caf\u00c3\u00a9 \u00ff"))),
  one('no phrase', answer(message('200'))),
  one('empty phrase', answer(message('200 '))),
  one('status 999', answer(message('999 x'))),
  one('status 600', answer(message('600 x'))),
  one(
    'headers',
    answer(
      message('200 OK', [
        'X-B: 1',
        'x-a:  padded \t',
        'X-b: 2',
        'Set-Cookie: a=1',
        'Set-Cookie: b=2',
        'X-Empty:',
        'X-Latin: \u00e9',
        'Cookie: a',
        'cookie: b',
        '10: ten',
        '9: nine',
      ]),
    ),
  ),
  one('one cookie', answer(message('200 OK', ['Set-Cookie: a=1', 'A: 1']))),
  one('huge header', answer(message('200 OK', [`X: ${'x'.repeat(16_390)}`]))),
  one('nearly huge header', answer(message('200 OK', [`X: ${'x'.repeat(16_300)}`]))),
  one(
    'many headers',
    answer(
      message(
        '200 OK',
        Array.from({ length: 2500 }, (_, index) => `X-${index}: y`),
      ),
    ),
  ),
  one('big body', answer(message('200 OK', [], 'z'.repeat(400_000)))),
  ...[
    '204 No Content',
    '205 Reset Content',
    '304 Not Modified',
    '302 Found',
    '300 x',
    '407 Proxy Authentication Required',
    '401 x',
    '500 Internal Server Error',
  ].flatMap((status) => [
    one(`status ${status}`, answer(message(status))),
    one(`status ${status} with a body`, answer(message(status, [], 'body'))),
    one(`status ${status} without a length`, ended(`HTTP/1.1 ${status}\r\n\r\n`)),
    one(
      `head ${status}`,
      answer(`HTTP/1.1 ${status}\r\nContent-Length: 10\r\n\r\n`),
      get(undefined, { method: 'HEAD' }),
    ),
    one(`head ${status} with a body`, answer(message(status, [], 'body')), get(undefined, { method: 'HEAD' })),
  ]),
];

const text = Buffer.from('decoded text '.repeat(50));
const gzip = zlib.gzipSync(text);
const deflate = zlib.deflateSync(text);
const raw = zlib.deflateRawSync(text);
const brotli = zlib.brotliCompressSync(text);
const zstd = zlib.zstdCompressSync(text);
const damaged = (bytes, at) => Buffer.from(bytes.map((byte, index) => (index === at ? byte ^ 0x55 : byte)));
const codings = [
  ['gzip', gzip],
  ['x-gzip', gzip],
  ['GZip', gzip],
  ['deflate', deflate],
  ['deflate', raw],
  ['br', brotli],
  ['zstd', zstd],
  ['gzip', text],
  ['deflate', text],
  ['br', text],
  ['zstd', text],
  ['identity', text],
  ['unknown', gzip],
  ['gzip, unknown', gzip],
  ['', gzip],
  ['gzip', ''],
  ['deflate', ''],
  ['br', ''],
  ['zstd', ''],
  ['gzip,', gzip],
  [' gzip ', gzip],
  ['identity, gzip', gzip],
  ['gzip, identity', gzip],
  ['gzip, br', zlib.brotliCompressSync(gzip)],
  ['br, gzip', zlib.gzipSync(brotli)],
  ['gzip, gzip, gzip, gzip, gzip', [1, 2, 3, 4].reduce((bytes) => zlib.gzipSync(bytes), gzip)],
  ['gzip, gzip, gzip, gzip, gzip, gzip', gzip],
  ['gzip', gzip.subarray(0, 5)],
  ['gzip', gzip.subarray(0, -3)],
  ['gzip', gzip.subarray(0, 20)],
  ['deflate', deflate.subarray(0, 12)],
  ['deflate', raw.subarray(0, 12)],
  ['deflate', deflate.subarray(0, 1)],
  ['br', brotli.subarray(0, 10)],
  ['zstd', zstd.subarray(0, 12)],
  ['zstd', zstd.subarray(0, 3)],
  ['gzip', Buffer.concat([gzip, gzip])],
  ['gzip', Buffer.concat([gzip, Buffer.from('junk')])],
  ['gzip', Buffer.concat([gzip, Buffer.alloc(4)])],
  ['deflate', Buffer.concat([deflate, Buffer.from('junk')])],
  ['br', Buffer.concat([brotli, Buffer.from('junk')])],
  ['zstd', Buffer.concat([zstd, zstd])],
  ['zstd', Buffer.concat([zstd, Buffer.from('junk')])],
  ['gzip', damaged(gzip, 12)],
  ['gzip', damaged(gzip, gzip.length - 6)],
  ['gzip', damaged(gzip, gzip.length - 1)],
  ['gzip', damaged(gzip, 2)],
  ['gzip', damaged(gzip, 3)],
  ['deflate', damaged(deflate, 5)],
  ['deflate', damaged(deflate, deflate.length - 1)],
  ['br', damaged(brotli, 4)],
  ['zstd', damaged(zstd, 5)],
  ['zstd', damaged(zstd, zstd.length - 1)],
].map(([coding, bytes], index) => one(`coding ${index} ${coding}`, encoded(coding, bytes)));
codings.push(
  one('coding of an error status', encoded('gzip', gzip, '500 x')),
  one('coding of a redirect', encoded('gzip', gzip, '302 x')),
  one(
    'coding of head',
    answer('HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: 9\r\n\r\n'),
    get(undefined, { method: 'HEAD' }),
  ),
  one(
    'coding of a truncated body',
    ended(`HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: 900\r\n\r\n${latin1(gzip)}`),
  ),
  one('coding in parts', {
    parts: [
      'HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nTransfer-Encoding: chunked\r\n\r\n',
      ...[...gzip].map((byte) => `1\r\n${String.fromCharCode(byte)}\r\n`),
      '0\r\n\r\n',
    ],
    pause: 1,
  }),
);

const redirect = (location, status = '302 Found', extra = []) =>
  answer(message(status, [...(location === undefined ? [] : [`Location: ${location}`]), ...extra], 'moved'));
const everywhere = {
  headers: [
    ['Authorization', 'Bearer t'],
    ['Cookie', 'a=1'],
    ['X-Kept', '1'],
    ['Content-Type', 'text/x'],
    ['Content-Language', 'en'],
    ['Proxy-Authorization', 'p'],
    ['Accept', 'a/b'],
  ],
  body: 'body',
  method: 'POST',
};
const redirects = [
  ...[
    '/next',
    'next?x#y',
    '//127.0.0.1:{0}/n',
    'http://127.0.0.1:{0}/n#own',
    '',
    '?q',
    '\u00c3\u00a9',
    '\u00e9',
    ' /spaced ',
    'http://',
    'ftp://127.0.0.1/',
    'mailto:x',
    'http://u:p@127.0.0.1:{0}/',
    'http://127.0.0.1:6000/',
    'http://127.0.0.1:{closed}/',
    undefined,
  ].map((location) => ({
    name: `redirect to ${location}`,
    servers: [{ answers: [redirect(location), answer(PLAIN)] }],
    requests: [get('http://127.0.0.1:{0}/a/b?c#frag')],
  })),
  ...['301 x', '302 x', '303 x', '307 x', '308 x', '300 x', '304 x'].flatMap((status) => [
    ...['POST', 'PUT', 'DELETE', 'PATCH'].map((method) => ({
      name: `${method} redirected by ${status}`,
      servers: [{ answers: [redirect('/n', status), answer(PLAIN)] }],
      requests: [get(undefined, { ...everywhere, method })],
    })),
    ...['GET', 'HEAD', 'DELETE'].map((method) => ({
      name: `${method} without a body redirected by ${status}`,
      servers: [
        {
          answers: [
            status.startsWith('30') && method === 'HEAD'
              ? answer(`HTTP/1.1 ${status}\r\nLocation: /n\r\n\r\n`)
              : redirect('/n', status),
            answer(PLAIN),
          ],
        },
      ],
      requests: [get(undefined, { method })],
    })),
  ]),
  {
    name: 'cross origin',
    servers: [{ answers: [redirect('http://127.0.0.1:{1}/n')] }, { answers: [answer(PLAIN)] }],
    requests: [get(undefined, everywhere)],
  },
  {
    name: 'cross origin 307',
    servers: [{ answers: [redirect('http://127.0.0.1:{1}/n', '307 x')] }, { answers: [answer(PLAIN)] }],
    requests: [get(undefined, everywhere)],
  },
  {
    name: 'cross origin credentials',
    servers: [{ answers: [redirect('http://u:p@127.0.0.1:{1}/n')] }, { answers: [answer(PLAIN)] }],
    requests: [get()],
  },
  {
    name: 'there and back',
    servers: [
      { answers: [redirect('http://127.0.0.1:{1}/n', '307 x'), answer(PLAIN)] },
      { answers: [redirect('http://127.0.0.1:{0}/m', '307 x')] },
    ],
    requests: [get(undefined, everywhere)],
  },
  {
    name: 'twenty redirects',
    servers: [{ answers: [...Array.from({ length: 20 }, (_, index) => redirect(`/${index}`)), answer(PLAIN)] }],
    requests: [get()],
  },
  {
    name: 'endless redirects',
    servers: [{ answers: Array.from({ length: 25 }, (_, index) => redirect(`/${index}`)) }],
    requests: [get()],
  },
  {
    name: 'redirect not followed',
    servers: [{ answers: [redirect('/n'), answer(PLAIN)] }],
    requests: [get(undefined, { manual: true }), get()],
  },
  {
    name: 'unfollowed redirect without a location',
    servers: [{ answers: [redirect(undefined)] }],
    requests: [get(undefined, { manual: true })],
  },
  {
    name: 'redirect with a late body',
    servers: [
      { answers: [answer(`HTTP/1.1 302 x\r\nLocation: /n\r\nContent-Length: 4\r\n\r\n`, 'late'), answer(PLAIN)] },
    ],
    requests: [get()],
  },
  {
    name: 'redirect with an endless body',
    servers: [{ answers: [answer('HTTP/1.1 302 x\r\nLocation: /n\r\nContent-Length: 40\r\n\r\nx'), answer(PLAIN)] }],
    requests: [get()],
  },
  {
    name: 'misdirected',
    servers: [{ answers: [answer(message('421 x', [], 'a')), answer(PLAIN)] }],
    requests: [get(undefined, everywhere)],
  },
  {
    name: 'misdirected twice',
    servers: [{ answers: [answer(message('421 x', [], 'a')), answer(message('421 x', [], 'b'))] }],
    requests: [get()],
  },
  {
    name: 'redirect without a referrer',
    servers: [{ answers: [redirect('/n', '302 x', ['Referrer-Policy: no-referrer']), answer(PLAIN)] }],
    requests: [get(undefined, { headers: [['Referer', 'http://a/']] })],
  },
];

const alive = (headers) => answer(message('200 OK', headers, 'ok'));
const twice = (name, headers, second = {}, first = {}) => ({
  name,
  servers: [{ answers: [alive(headers), alive([])] }],
  requests: [get(undefined, first), get(undefined, second)],
});
const reuse = [
  twice('reused', []),
  twice('reused by POST', [], { method: 'POST', body: 'x' }),
  twice('not reused after close', ['Connection: close']),
  twice('not reused after HEAD', [], {}, { method: 'HEAD' }),
  twice('not reused after DELETE with a body', [], {}, { method: 'DELETE', body: 'x' }),
  twice('reused after DELETE', [], {}, { method: 'DELETE' }),
  twice('not reused when asked to close', [], {}, { headers: [['Connection', 'close']] }),
  twice('kept for a second', ['Keep-Alive: timeout=3'], { wait: 700 }),
  twice('gone after a second', ['Keep-Alive: timeout=3'], { wait: 1300 }),
  twice('no time to keep', ['Keep-Alive: timeout=2']),
  twice('keep alive without a time', ['Keep-Alive: max=5'], { wait: 3000 }),
  twice('odd keep alive', ['Keep-Alive: max=5, Timeout=3'], { wait: 1300 }),
  twice('default time', [], { wait: 3500 }),
  twice('past the default time', [], { wait: 4300 }),
  twice('long time', ['Keep-Alive: timeout=60'], { wait: 4300 }),
  {
    name: 'reused after chunks',
    servers: [{ answers: [answer(chunked(['a'])), alive([])] }],
    requests: [get(), get()],
  },
  {
    name: 'not reused after 1.0',
    servers: [{ answers: [answer('HTTP/1.0 200 OK\r\nContent-Length: 1\r\n\r\na'), alive([])] }],
    requests: [get(), get()],
  },
  {
    name: 'reused after kept 1.0',
    servers: [
      { answers: [answer('HTTP/1.0 200 OK\r\nConnection: keep-alive\r\nContent-Length: 1\r\n\r\na'), alive([])] },
    ],
    requests: [get(), get()],
  },
  {
    name: 'closed while idle',
    servers: [{ answers: [{ parts: [PLAIN], then: 'end' }, alive([])] }],
    requests: [get(), get(undefined, { wait: 200 })],
  },
  {
    name: 'reset while idle',
    servers: [{ answers: [{ parts: [PLAIN], then: 'reset' }, alive([])] }],
    requests: [get(), get(undefined, { wait: 200 })],
  },
  {
    name: 'noise while idle',
    servers: [{ answers: [answer(PLAIN, 'noise'), alive([])] }],
    requests: [get(), get(undefined, { wait: 200 })],
  },
  {
    name: 'blank lines while idle',
    servers: [{ answers: [answer(PLAIN, '\r\n\r\n'), alive([])] }],
    requests: [get(), get(undefined, { wait: 200 })],
  },
  {
    name: 'too long and again',
    servers: [{ answers: [answer(`${PLAIN}more`), alive([])] }],
    requests: [get(), get(undefined, { wait: 200 })],
  },
  {
    name: 'reused after 204',
    servers: [{ answers: [answer('HTTP/1.1 204 x\r\n\r\n'), alive([])] }],
    requests: [get(), get(undefined, { wait: 50 })],
  },
  {
    name: 'reused after 304',
    servers: [{ answers: [answer('HTTP/1.1 304 x\r\n\r\n'), alive([])] }],
    requests: [get(), get(undefined, { wait: 50 })],
  },
  {
    name: 'reused after 204 with a length',
    servers: [{ answers: [answer('HTTP/1.1 204 x\r\nContent-Length: 0\r\n\r\n'), alive([])] }],
    requests: [get(), get(undefined, { wait: 50 })],
  },
  {
    name: 'reused after a failed decoding',
    servers: [{ answers: [encoded('gzip', text), alive([])] }],
    requests: [get(), get(undefined, { wait: 50 })],
  },
  {
    name: 'at the same time',
    servers: [{ answers: [{ parts: ['', PLAIN], pause: 100 }, { parts: ['', PLAIN], pause: 100 }, alive([])] }],
    requests: [get(), get()],
    concurrent: true,
  },
];

const slow = { parts: ['', PLAIN], pause: 400 };
const aborts = [
  one('aborted before', answer(PLAIN), get(undefined, { abort: 'before' })),
  one('aborted while waiting', slow, get(undefined, { abort: 100 })),
  one('timed out while waiting', slow, get(undefined, { timeout: 100 })),
  one(
    'aborted during the body',
    { parts: ['HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nab', 'cd'], pause: 400 },
    get(undefined, { abort: 150 }),
  ),
  one('aborted with a bad url', answer(PLAIN), get('nope', { abort: 'before' })),
  one('aborted after', answer(PLAIN), get(undefined, { abort: 300, wait: 0 })),
  {
    name: 'aborted and again',
    servers: [{ answers: [slow, alive([])] }],
    requests: [get(undefined, { abort: 100 }), get(undefined, { wait: 500 })],
  },
];

export const cases = [...requests, ...urls, ...responses, ...codings, ...redirects, ...reuse, ...aborts];

const SEEDS = [
  PLAIN,
  chunked(['ab', 'cdefgh'], 'X-T: 1\r\n'),
  'HTTP/1.1 200 OK\r\nX-A: b\r\nConnection: close\r\n\r\nbody',
  'HTTP/1.0 200 OK\r\nConnection: keep-alive\r\nContent-Length: 4\r\n\r\nbody',
  'HTTP/1.1 200 OK\r\nTransfer-Encoding: gzip, chunked\r\n\r\n2;x=y;z="q"\r\nok\r\n0\r\n\r\n',
  'HTTP/1.1 103 Hints\r\nA: b\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 1\r\n\r\nx',
  'HTTP/1.1 200 OK\r\nKeep-Alive: timeout=9\r\nConnection: x, keep-alive , y\r\nContent-Length: 3 \r\n\r\nabc',
];
const PIECES = [
  ' ',
  '\t',
  '\r',
  '\n',
  '\r\n',
  '\r\n\r\n',
  '\u0000',
  '\u007f',
  '\u00e9',
  ':',
  ';',
  ',',
  '=',
  '"',
  '\\',
  '0',
  '1',
  '5',
  'a',
  'f',
  'g',
  '-1',
  '99999999999999999999',
  'ffffffffffffffffff',
  '/',
  '.',
  'HTTP/1.1 ',
  'HTTP/2.0 ',
  'HTTP/0.9 ',
  'RTSP/1.0 ',
  '100 ',
  '101 ',
  '204 ',
  '304 ',
  '205 ',
  '42 ',
  'Content-Length: 2\r\n',
  'content-length: 0\r\n',
  'Content-Length:\r\n',
  'Transfer-Encoding: chunked\r\n',
  'Transfer-Encoding: identity\r\n',
  'Transfer-Encoding: chunked, gzip\r\n',
  'Transfer-Encoding: chunkedx\r\n',
  'Connection: close\r\n',
  'Connection: upgrade\r\n',
  'Upgrade: x\r\n',
  'Proxy-Connection: close\r\n',
  'X: \r\n y\r\n',
  'X : y\r\n',
  'Content-Lengthy: x\r\n',
  'chunked',
  'close',
  'keep-alive',
  'upgrade',
];

export const mutations = (count, { below, pick, chance }) =>
  Array.from({ length: count }, (_, index) => {
    let text = pick(SEEDS);
    for (let edits = below(3) + 1; edits > 0; edits--) {
      const at = below(text.length + 1);
      text = text.slice(0, at) + (chance(0.75) ? pick(PIECES) : '') + text.slice(at + (chance(0.5) ? below(6) : 0));
    }
    return one(`mutation ${index}`, ended(text), get(undefined, chance(0.1) ? { method: 'HEAD' } : {}));
  });
