import { expect } from '@jest/globals';
import { Correspondence, byFixedText } from './correspondence.mjs';
import { describeOutgoing } from './http.mjs';
import { dumpTables, makeRepeatable, openDatabase } from './postgres.mjs';
import { SIDES, comparableOutput, createPackage, runCommand } from './roles.mjs';
import { startRecorder } from './servers.mjs';

const LOG_ENTRY = /^\[TIME\] .*(?:\n {4}.*)*\n?/gm;

/** A thread of its own writes the log of the original, so its place between the other lines varies. */
const splitOutput = (text) => ({
  stdout: text.replaceAll(LOG_ENTRY, '').split('\n'),
  logs: byFixedText(text.match(LOG_ENTRY) ?? []),
});

const runOn = async (side, name, { args, input, env, files = {}, reads = [], services = {}, seed, tables = [] }) => {
  const cleanups = [];
  const open = async (resource, close) => {
    cleanups.push(() => close(resource));
    return resource;
  };
  try {
    const directory = await open(createPackage(files), (created) => created.remove());
    const database = seed && (await open(await openDatabase(), (opened) => opened.drop()));
    if (database) {
      await makeRepeatable(database.db);
      await seed(database.db);
    }
    const recorders = {};
    for (const [origin, answer] of Object.entries(services)) {
      recorders[origin] = await open(await startRecorder(answer), (recorder) => recorder.close());
    }
    const hosts = Object.fromEntries(Object.entries(recorders).map(([host, { origin }]) => [host, origin]));
    const result = await runCommand(side, name, {
      ...{ args, input, directory: directory.directory },
      hosts: Object.keys(hosts).length > 0 ? hosts : undefined,
      env: { ...(database && { POSTGRES_DATABASE: database.name }), ...env },
    });
    return {
      status: result.status,
      signal: result.signal,
      ...splitOutput(comparableOutput(result.stdout)),
      stderr: comparableOutput(result.stderr).split('\n'),
      files: Object.fromEntries(reads.map((file) => [file, directory.read(file)])),
      requests: byFixedText(Object.values(recorders).flatMap(({ take }) => take().map(describeOutgoing))),
      rows: database ? await dumpTables(database.db, tables) : {},
      names: Object.values(recorders).map(({ origin }) => new URL(origin).host),
    };
  } finally {
    for (const cleanup of cleanups.toReversed()) {
      await cleanup();
    }
  }
};

/**
 * Runs a command in both versions, each in its own package directory and with its own database if there is a `seed`, and
 * returns what they did: exit code, output, the files in `reads`, the rows of `tables` and the requests to `services`.
 */
export const runBoth = (name, options) => Promise.all(SIDES.map((side) => runOn(side, name, options)));

const ROUTE = /\[(?:RoutesResolver|RouterExplorer)\]/;

/** A role announces its routes. Those that exist in Rust have to come in the order of the original. */
const compareRoutes = (typescript, rust) => {
  const [expected, actual] = [typescript, rust].map(({ stdout }) => stdout.filter((line) => ROUTE.test(line)));
  expect(actual).toEqual(expected.filter((line) => actual.includes(line)));
  for (const result of [typescript, rust]) {
    result.stdout = result.stdout.filter((line) => !ROUTE.test(line));
  }
};

/** Also for a role that does not start. `except` names effects that differ from one run of a version to the next. */
export const compareCommand = async (name, options) => {
  const [{ names, ...typescript }, { names: others, ...rust }] = await runBoth(name, options);
  compareRoutes(typescript, rust);
  for (const effect of options.except ?? []) {
    delete typescript[effect];
    delete rust[effect];
  }
  const values = new Correspondence(Object.fromEntries(names.map((host, index) => [host, [host, others[index]]])));
  const [left, right] = values.align(JSON.stringify(typescript, null, 2), JSON.stringify(rust, null, 2));
  expect(right.split('\n')).toEqual(left.split('\n'));
  return typescript;
};
