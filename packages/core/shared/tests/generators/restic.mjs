import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRandom, describeError, digest, fromPackages, outcome, writeFixture } from './support.mjs';

// Both zod versions share one global locale, and in the orchestrator the older one is loaded last.
await fromPackages('yucca-sdk/orchestration-api/dist/index.js');
const restic = await fromPackages('../node_modules/.pnpm/node_modules/@futo-org/restic-wrapper/dist/index.mjs');
const random = createRandom(190);
const { below, chance, pick, times } = random;

const texts = ['a', '', 'é漢', '-x', '/data/photos', String.raw`C:\data`, 'k=v', '=', 'a\n=b', 'tag,other', '10%', 'latest'];
const word = () => pick(texts);
const words = () => times(3, word);
const optionalWord = () => (chance(0.15) ? undefined : word());

const operations = {
  backup: [restic.backup, () => ({ files: words() }), (builder, { files }) => builder.addFile(...files)],
  cat: [restic.cat, () => ({ target: optionalWord(), id: optionalWord() }), (builder, { target, id }) => builder.target(target, id)],
  check: [restic.check, () => ({ snapshots: words() }), (builder, { snapshots }) => builder.snapshot(...snapshots)],
  copy: [restic.copy, () => ({ snapshots: words() }), (builder, { snapshots }) => builder.snapshot(...snapshots)],
  diff: [
    restic.diff,
    () => ({ compare: chance(0.2) ? undefined : [word(), word()] }),
    (builder, { compare }) => (compare ? builder.compare(...compare) : builder),
  ],
  dump: [
    restic.dump,
    () => ({ snapshot: optionalWord(), file: optionalWord(), target: optionalWord() }),
    (builder, { snapshot, file, target }) => builder.snapshot(snapshot).file(file).target(target),
  ],
  find: [
    restic.find,
    () => ({ search: pick(['blob', 'tree', 'object']), matches: words() }),
    (builder, { search, matches }) => {
      builder[search]();
      matches.map((match) => builder.match(match));
    },
  ],
  forget: [restic.forget, () => ({ snapshots: words() }), (builder, { snapshots }) => builder.snapshot(...snapshots)],
  init: [restic.init, () => ({}), () => {}],
  keyAdd: [
    restic.keyAdd,
    () => ({ newPasswordFile: optionalWord() }),
    (builder, { newPasswordFile }) => newPasswordFile === undefined || builder.newPasswordFile(newPasswordFile),
  ],
  keyAddWithoutPassword: [restic.keyAdd, () => ({}), (builder) => builder.newInsecureNoPassword()],
  keyList: [restic.keyList, () => ({}), () => {}],
  keyRemove: [restic.keyRemove, () => ({ keyId: optionalWord() }), (builder, { keyId }) => builder.keyId(keyId)],
  list: [restic.list, () => ({ kind: optionalWord() }), (builder, { kind }) => builder.type(kind)],
  ls: [
    restic.ls,
    () => ({ snapshot: optionalWord(), directories: words() }),
    (builder, { snapshot, directories }) => builder.snapshot(snapshot).directory(...directories),
  ],
  migrate: [
    restic.migrate,
    () => ({ migration: optionalWord() }),
    (builder, { migration }) => {
      builder.migration(migration);
    },
  ],
  mount: [restic.mount, () => ({ mountpoint: optionalWord() }), (builder, { mountpoint }) => builder.mountpoint(mountpoint)],
  prune: [restic.prune, () => ({}), () => {}],
  recover: [restic.recover, () => ({}), () => {}],
  repair: [
    restic.repair,
    () => ({ target: pick([undefined, 'index', 'snapshots', ['p1'], ['p1', 'p2']]) }),
    (builder, { target }) => {
      if (target === 'index' || target === 'snapshots') {
        builder[target]();
      } else if (target) {
        builder.pack(...target);
      }
    },
  ],
  restore: [restic.restore, () => ({ snapshot: optionalWord() }), (builder, { snapshot }) => builder.snapshot(snapshot)],
  rewrite: [restic.rewrite, () => ({ snapshots: words() }), (builder, { snapshots }) => builder.snapshot(...snapshots)],
  snapshots: [restic.snapshots, () => ({ snapshots: words() }), (builder, { snapshots }) => builder.snapshot(...snapshots)],
  stats: [
    restic.stats,
    () => ({ mode: pick(['RestoreSize', 'FilesByContents', 'BlobsPerFile', 'RawData']), snapshots: words() }),
    (builder, { mode, snapshots }) => builder[`mode${mode}`]().snapshot(...snapshots),
  ],
  tag: [restic.tag, () => ({ snapshots: words() }), (builder, { snapshots }) => builder.snapshot(...snapshots)],
  unlock: [restic.unlock, () => ({}), () => {}],
};

const scopes = [
  { paths: ['/a'], patterns: ['*.tmp', '/a/{b,c}'] },
  { patterns: [], paths: [], extra: 1 },
  { paths: ['/a'] },
  { paths: 'x', patterns: [1] },
];
const plainValues = [
  { $undefined: true }, null, true, false, '', 'a', 'k=v', '10k', '1.5G', '2T', '1.k', 'host', 'host,tags', 'paths,', '/x', String.raw`\x`, 'x',
  'auto', 'latest', 'stable', 'tar', 'mtime', 'if-changed', 0, 1, 2, 3, -1, 1.5, 128, 1e21, 1e-7, 2 ** 53, -(2 ** 53), { $number: 'NaN' },
  { $number: 'Infinity' }, { $number: '-Infinity' }, { $date: 0 }, { $date: 1_798_000_000_123 }, {}, [], ['a'],
];
const decode = (value) => {
  if (value?.$undefined) {
    return;
  }
  if (value?.$number) {
    return Number(value.$number);
  }
  return value?.$date === undefined ? value : new Date(value.$date);
};
const listKeys = new Set([
  'host', 'path', 'tag', 'exclude', 'excludeFile', 'excludeIfPresent', 'filesFrom', 'filesFromRaw', 'filesFromVerbatim', 'iexclude',
  'iexcludeFile', 'iexcludeScopedGlob', 'keepTag', 'pathTemplate', 'excludeXattr', 'iinclude', 'iincludeFile', 'include', 'includeFile',
  'includeXattr', 'target', 'add', 'remove', 'set', 'snapshot',
]);
const inherited = new Set(Object.getOwnPropertyNames(restic.unlock()).filter((key) => key.startsWith('_')));
const settersOf = (builder) => Object.keys(builder).filter((key) => typeof builder[key] === 'function' && !inherited.has(key));
const goodValues = (create, key) =>
  plainValues.filter((value) => 'ok' in outcome(() => create()[key](decode(value))));

const compatible = new Map();
const randomCall = (name, create) => {
  const key = pick(settersOf(create()));
  if (listKeys.has(key) && !(['backup', 'keyAdd', 'keyAddWithoutPassword'].includes(name) && key === 'host')) {
    const items = key === 'iexcludeScopedGlob' ? scopes.slice(0, chance(0.85) ? 2 : 4) : ['a', '/b', '', String.raw`\c`, 'é'];
    return { key, values: chance(0.08) ? [pick(plainValues)] : times(3, () => pick(items)) };
  }
  const id = `${name}.${key}`;
  if (!compatible.has(id)) {
    compatible.set(id, goodValues(create, key));
  }
  return { key, value: pick(chance(0.93) ? compatible.get(id) : plainValues) };
};

process.env.PATH = '/usr/bin';
process.env.HOME = '/home/ann';
process.env.TZ = 'UTC';

const secrets = [undefined, ['password', 's3cret'], ['passwordFile', '/key'], ['passwordCommand', 'pass show'], ['insecureNoPassword']];
const locations = [undefined, ['repository', 'rest:https://backups.test/x'], ['repositoryFile', '/repo']];
const buildCase = (name, given) => {
  const [create, makeTail, applyTail] = operations[name];
  const tail = makeTail();
  const calls = given ?? times(6, () => randomCall(name, create));
  const secret = chance(0.1) ? undefined : pick(secrets);
  const location = chance(0.1) ? undefined : pick(locations.slice(1));
  const result = outcome(() => {
    const builder = create();
    applyTail(builder, tail);
    for (const { key, value, values } of calls) {
      builder[key](...(values ? values.map((item) => decode(item)) : [decode(value)]));
    }
    for (const [method, ...given] of [secret, location].filter(Boolean)) {
      builder[method](...given);
    }
    builder.validate();
    return [builder.toArgs(), builder.toEnv(), builder.format()];
  });
  if (result.error) {
    result.error = [result.error.type, result.error.text.length > 120 ? digest(result.error.text) : result.error.text];
  }
  return [name, tail, calls, secret ?? null, location ?? null, result.ok ?? null, result.error ?? null];
};
const names = Object.keys(operations);
const coerced = [{ $date: 1_798_000_000_123 }, { $date: -62_198_755_200_001 }, { $undefined: true }, null, true, {}, ['a', 1]];
writeFixture('restic-arguments.json', [
  ...Array.from({ length: 468 }, (_, index) => buildCase(names[index % names.length])),
  buildCase('rewrite', [{ key: 'iexclude', values: coerced }]),
]);

const id = 'f1a2b3c4d5e6f7';
const changes = {
  files_new: 1, files_changed: 0, files_unmodified: 2, dirs_new: 1, dirs_changed: 0, dirs_unmodified: 3, data_blobs: 4, tree_blobs: 5,
  data_added: 1024, data_added_packed: 900, total_files_processed: 3, total_bytes_processed: 4096,
};
const moments = { backup_start: '2026-12-28T10:11:12.123456789+01:00', backup_end: '2026-12-28T10:12:00Z' };
const snapshot = {
  time: '2026-12-28T10:11:12.123456789-05:00', parent: id, tree: id, paths: ['/a', '/b'], hostname: 'host', username: 'ann', uid: 501, gid: 20,
  excludes: ['*.tmp'], tags: ['x'], program_version: 'restic 0.19.1', summary: { ...moments, ...changes }, id, short_id: 'f1a2b3c4',
};
const node = {
  message_type: 'node', struct_type: 'node', name: 'a', type: 'file', path: '/a', uid: 0, gid: 0, size: 3, mode: 420, permissions: '-rw-r--r--',
  atime: '2026-12-28T10:11:12Z', mtime: '2026-12-28T10:11:12Z', ctime: '2026-12-28T10:11:12Z', inode: 12,
};
const progress = { seconds_elapsed: 3, total_files: 10, total_bytes: 100 };
const restored = { ...progress, files_restored: 1, files_skipped: 2, files_deleted: 0, bytes_restored: 10, bytes_skipped: 5 };
const located = { id, path: '/a', parent_tree: id, snapshot: id, time: '2026-12-28T10:11:12Z' };
const sizes = { snapshots_count: 2, total_file_count: 4, total_size: 100 };
const diffStatistics = { files: 1, dirs: -1, others: 0, data_blobs: 1, tree_blobs: 2, bytes: 10 };
const samples = [
  ['backup', {}, { message_type: 'status', ...progress, seconds_remaining: 4, percent_done: 0.25, files_done: 1, bytes_done: 9, error_count: 0, current_files: ['/a'] }],
  ['backup', {}, { message_type: 'verbose_status', action: 'new', item: '/a', duration: 0.1, data_size: 1, data_size_in_repo: 2, metadata_size: 3, metadata_size_in_repo: 4, total_files: 0 }],
  ['backup', {}, { message_type: 'summary', dry_run: true, ...changes, ...moments, total_duration: 1.5, snapshot_id: id }],
  ['check', {}, { message_type: 'summary', num_errors: 0, broken_packs: null, suggest_repair_index: false, suggest_prune: true }],
  ['diff', {}, { message_type: 'change', path: '/a', modifier: '+' }],
  ['diff', {}, { message_type: 'statistics', source_snapshot: id, target_snapshot: id, changes_files: 1, added: diffStatistics, removed: diffStatistics }],
  ['find', { search: 'object' }, [{ hits: 1, snapshot: id, matches: [{ ...node, device_id: 3, links: 1, link_target: '/b', user: 'ann', group: 'staff' }] }]],
  ['find', { search: 'blob' }, [{ object_type: 'blob', ...located }]],
  ['find', { search: 'tree' }, [{ object_type: 'tree', ...located }]],
  ['forget', {}, [{ tags: null, host: 'h', paths: ['/a'], keep: [snapshot], remove: null, reasons: [{ snapshot, matches: ['last snapshot'] }] }]],
  ['init', {}, { message_type: 'initialized', id, repository: 'rest:https://backups.test/x' }],
  ['keyList', {}, [{ current: true, id, userName: 'ann', hostName: 'h', created: '2026-12-28 10:11:12' }]],
  ['ls', {}, { message_type: 'snapshot', struct_type: 'snapshot', ...snapshot }],
  ['ls', {}, node],
  ['restore', {}, { message_type: 'status', ...restored, percent_done: 0.5 }],
  ['restore', {}, { message_type: 'verbose_status', action: 'restored', item: '/a', size: 5 }],
  ['restore', {}, { message_type: 'summary', ...restored }],
  ['snapshots', {}, [snapshot, { ...snapshot, summary: undefined }]],
  ['stats', { mode: 'RestoreSize' }, sizes],
  ['stats', { mode: 'FilesByContents' }, sizes],
  ['stats', { mode: 'BlobsPerFile' }, { ...sizes, total_blob_count: 8 }],
  ['stats', { mode: 'RawData' }, { ...sizes, total_blob_count: 8, compression_progress: 100, compression_ratio: 1.5, compression_space_saving: 33.3, total_uncompressed_size: 150 }],
  ['tag', {}, { message_type: 'changed', old_snapshot_id: id, new_snapshot_id: id }],
  ['tag', {}, { message_type: 'summary', changed_snapshots: 2 }],
  ['unlock', { version: true }, { message_type: 'version', version: '0.19.1+futo.2', go_version: 'go1.27', go_os: 'linux', go_arch: 'arm64' }],
].map((sample) => JSON.parse(JSON.stringify(sample)));

const { VersionArgumentBuilder } = await (async () => {
  let captured;
  const directory = mkdtempSync(join(tmpdir(), 'restic-version-'));
  const executable = join(directory, 'restic');
  writeFileSync(executable, '#!/bin/sh\necho \'{"message_type":"version","version":"1","go_version":"1","go_os":"1","go_arch":"1"}\'\n');
  chmodSync(executable, 0o755);
  process.env.PATH = `${directory}:/usr/bin:/bin`;
  const repositoryBuilder = Object.getPrototypeOf(Object.getPrototypeOf(restic.unlock()));
  const base = Object.getPrototypeOf(repositoryBuilder);
  const { validate } = base;
  base.validate = function () {
    captured = this;
    return validate.call(this);
  };
  await restic.version();
  base.validate = validate;
  process.env.PATH = '/usr/bin';
  rmSync(directory, { recursive: true });
  return { VersionArgumentBuilder: captured.constructor };
})();

const builderFor = (name, tail) => {
  if (tail.version) {
    return new VersionArgumentBuilder();
  }
  const builder = operations[name][0]();
  if (tail.search) {
    builder[tail.search]();
  }
  if (tail.mode) {
    builder[`mode${tail.mode}`]();
  }
  return builder;
};
const replacements = [
  null, true, false, 0, 1, -1, 1.5, 2 ** 53, -(2 ** 53), 1e300, '', 'x', 'status', 'summary', 'node', 'snapshot', 'blob', 'new', '2026-12-28', '2026-13-45',
  '+05', 'Mon, 28 Dec 2026 10:11:12 GMT', '0001-01-01T00:00:00Z', [], ['a'], [1], [null], {}, { message: 'x' }, { extra: 1 },
];
const walk = (value, path = []) => [
  path,
  ...(value !== null && typeof value === 'object' ? Object.keys(value).flatMap((key) => walk(value[key], [...path, key])) : []),
];
const mutated = (sample, edits) => {
  const root = { value: structuredClone(sample) };
  for (const [path, replacement] of edits) {
    const parent = path.slice(0, -1).reduce((at, key) => at?.[key], root);
    if (parent === null || typeof parent !== 'object') {
      continue;
    }
    if (replacement === '$delete') {
      if (!Array.isArray(parent)) {
        delete parent[path.at(-1)];
      }
    } else if (!Array.isArray(parent) || path.at(-1) in parent) {
      parent[path.at(-1)] = structuredClone(replacement);
    }
  }
  return root.value;
};
const parsed = (index, edits) => {
  const [name, tail, sample] = samples[index];
  const builder = builderFor(name, tail);
  const { ok, error } = outcome(() => JSON.stringify(builder.parse(mutated(sample, edits))));
  return error?.text ?? ok;
};
const messageCase = (index, edits) => [index, edits, digest(parsed(index, edits))];
writeFixture('restic-messages.json', {
  samples,
  plain: samples.map((_, index) => parsed(index, [])),
  cases: [
    ...samples.flatMap(([, , sample], index) =>
      walk(sample, ['value']).flatMap((path) => [messageCase(index, [[path, '$delete']]), messageCase(index, [[path, pick(replacements)]])]),
    ),
    ...Array.from({ length: 1000 }, () => {
      const index = below(samples.length);
      const paths = walk(samples[index][2], ['value']);
      return messageCase(index, Array.from({ length: 1 + below(3) }, () => [pick(paths), chance(0.2) ? '$delete' : pick(replacements)]));
    }),
  ],
});

const exitClasses = { 1: 'ResticCommandFailedError', 3: 'ResticBackupCommandCouldNotReadSourceDataError' };
const errorLines = [
  '{"message_type":"exit_error","code":1,"message":"Fatal: x"}', '{"message_type":"exit_error","code":1.5,"message":"x"}',
  '{"message_type":"error","error":{"message":"denied"},"during":"archival","item":"/a"}', '{"message_type":"error"}',
  '{"message_type":"error","message":"outer","error":{"message":"inner"}}', '{"message_type":"error","message":""}',
  '{"message_type":"error","error":{},"message":"m"}', '{"message_type":"error","during":"","item":"","message":"m"}',
  '{"message_type":"raw","message":"r","extra":1}', '{"message_type":"other"}', 'Fatal: plain', '', '  ', '{', 'null', '[]', '"x"', ' {"message_type":"error"} ',
];
const stderrs = [
  '', '\n', ' \uFEFF\u0085', ...errorLines, ...Array.from({ length: 60 }, () => times(4, () => pick(errorLines)).join('\n') + pick(['', '\n', ' \r\n'])),
];
const describeExit = (create) => (stderr) => {
  const error = create(stderr.trimEnd());
  return [stderr, describeError(error), error.error ?? null];
};
const runExit = (code, stderr) =>
  new Promise((resolve) => {
    const directory = mkdtempSync(join(tmpdir(), 'restic-exit-'));
    const executable = join(directory, 'restic');
    writeFileSync(join(directory, 'stderr'), stderr);
    writeFileSync(executable, `#!/bin/sh\n/bin/cat ${directory}/stderr >&2\nexit ${code}\n`);
    chmodSync(executable, 0o755);
    process.env.PATH = `${directory}:/usr/bin:/bin`;
    const done = (value) => {
      rmSync(directory, { recursive: true });
      resolve(value);
    };
    restic.unlock().repository('r').password('p').run().then(() => done(null), (error) => done([describeError(error), error.error ?? null]));
  });
const exits = [];
for (const code of [0, 1, 2, 3, 4, 10, 11, 12, 13, 130, 137, 255]) {
  exits.push([code, `${errorLines[2]}\nplain \n`, await runExit(code, `${errorLines[2]}\nplain \n`)]);
}
writeFixture('restic-exits.json', {
  exits,
  parsed: stderrs.map(describeExit((message) => new restic[exitClasses[1]](message))),
});

const backupLine = JSON.stringify(samples[2][2]);
const forgetLine = JSON.stringify(samples[9][2]);
const outputs = [
  ['backup', [`${backupLine}\n${backupLine}\n`]],
  ['backup', [`${backupLine.slice(0, 40)}`, `${backupLine.slice(40)}\n\n\n`, backupLine]],
  ['backup', [`\uFEFF${backupLine}\n`]],
  ['backup', [`${backupLine}\nnot json\n`]],
  ['backup', ['']],
  ['forget', [`Applying Policy\n${forgetLine}\n[]\n[1/2] packs\n`]],
  ['stats', [`[0:01] 1 snapshots\n${JSON.stringify(sizes)}\n`]],
  ['stats', [`[0:01 ] x\n${JSON.stringify(sizes)}\n`]],
  ['ls', [`${JSON.stringify(samples[12][2])}\n${JSON.stringify(node)}\n`]],
  ['list', ['a\n\nb\n']],
  ['prune', ['done\n']],
  ['keyList', [JSON.stringify(samples[11][2])]],
  ['keyList', ['oops']],
  ['cat', ['{"a": [1, 2]}']],
];
const tails = { cat: { target: 'config' }, backup: { files: ['/a'] }, ls: { snapshot: 'latest', directories: [] }, list: { kind: 'keys' } };
const defaults = { snapshots: [], mode: 'RestoreSize' };
const runOutput = (name, chunks) =>
  new Promise((resolve) => {
    const directory = mkdtempSync(join(tmpdir(), 'restic-output-'));
    const executable = join(directory, 'restic');
    chunks.forEach((chunk, index) => writeFileSync(join(directory, `${index}`), chunk));
    writeFileSync(executable, `#!/bin/sh\n${chunks.map((_, index) => `/bin/cat ${directory}/${index}`).join('\n')}\n`);
    chmodSync(executable, 0o755);
    process.env.PATH = `${directory}:/usr/bin:/bin`;
    const [create, , applyTail] = operations[name];
    const builder = create().repository('r').password('p');
    applyTail(builder, { ...defaults, ...tails[name] });
    const events = [];
    builder.on('event', (event) => events.push(event));
    const done = (value) => {
      rmSync(directory, { recursive: true });
      resolve(value);
    };
    builder.run().then(
      (value) => done({ events, value: value ?? null }),
      (error) => done({ events, error: describeError(error) }),
    );
  });
const { error: printError } = console;
console.error = () => {};
const runs = [];
for (const [name, chunks] of outputs) {
  runs.push([name, { ...defaults, ...tails[name] }, chunks, await runOutput(name, chunks)]);
}
console.error = printError;
writeFixture('restic-output.json', runs);

const versions = [
  '0.19.1', '0.19.1+futo.1', '0.19.1+futo.2', '0.19.1+futo.2.dirty', '0.19.1+futo.', '0.19.1+futo.x', '0.19.1+futo.0', '0.19.1+futo.12', '+futo.1234567',
  '+futo.123456', '+futo.2x', '+futo.x+futo.3', '+futo.2-dirty', 'futo.2', '+futo.02', '+futo.2\n', '',
];
writeFixture('restic-versions.json', versions.map((version) => [version, restic.features({ version })]));
