// node tests/oracle/processes.mjs <directory>
// What child processes do under node:child_process, as JSON on a line.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe } from './describe.mjs';

const directory = process.argv[2];
const sh = (script, more) => ({ program: '/bin/sh', arguments: ['-c', script], ...more });
const cases = [
  sh('echo out; echo err >&2; exit 3'),
  sh('exit 0'),
  sh('kill -9 $$'),
  sh('kill -USR1 $$'),
  { program: 'no-such-program', arguments: ['a', 'b c'] },
  { program: join(directory, 'plain'), arguments: [] },
  { program: directory, arguments: [] },
  { program: '', arguments: [] },
  { program: 'a\0b', arguments: [] },
  { program: 'sh', arguments: ['-c', 'a\0b'] },
  sh('pwd', { directory }),
  sh('pwd', { directory: join(directory, 'missing') }),
  { program: 'parity-script', arguments: ['argument'], environment: { PATH: directory, VALUE: 'é = b' } },
  { program: 'parity-script', arguments: [], environment: {} },
  sh('echo "${HOME-none} $VALUE"', { environment: { VALUE: '1' } }),
  sh('test "$(ps -o pgid= -p $$ | tr -d " ")" = $$ && echo leads', { detached: true }),
  sh('test "$(ps -o pgid= -p $$ | tr -d " ")" = $$ && echo leads'),
  sh('cat; echo end', { steps: [['write', 'one '], ['write', 'two '], ['end']] }),
  sh('cat', { steps: [['write', 'x'.repeat(300_000)], ['end'], ['write', 'late']] }),
  sh('exec sleep 5', { steps: [['wait'], ['kill', 'SIGTERM']] }),
  sh('exec sleep 5', { steps: [['wait'], ['kill', 'SIGKILL'], ['exit'], ['kill', 'SIGTERM'], ['write', 'late']] }),
  sh('trap "echo caught; exit 7" INT; echo ready; while :; do sleep 0.05; done', {
    steps: [['wait'], ['kill', 'SIGINT']],
  }),
  sh('exec <&-; sleep 0.4', { steps: [['wait'], ['write', 'nobody reads']] }),
  sh('cat; echo quiet', { stdin: 'ignore' }),
  sh('echo out; echo err >&2', { stdout: 'ignore' }),
  sh('echo out; echo err >&2', { stderr: 'ignore' }),
  sh('head -c 3000000 /dev/zero | tr "\\0" x'),
  sh('sleep 0.3 & echo first'),
];

const run = async ({
  program,
  arguments: list,
  environment,
  directory: cwd,
  detached,
  stdin = 'pipe',
  stdout = 'pipe',
  stderr = 'pipe',
  steps = [],
}) => {
  const seen = { stdout: '', stderr: '', events: [], steps: [] };
  let child;
  try {
    child = spawn(program, list, {
      stdio: [stdin, stdout, stderr],
      ...(environment && { env: environment }),
      ...(cwd && { cwd }),
      ...(detached && { detached }),
    });
  } catch (error) {
    return { thrown: describe(error) };
  }
  seen.started = child.pid !== undefined;
  child.stdout?.on('data', (chunk) => (seen.stdout += chunk));
  child.stderr?.on('data', (chunk) => (seen.stderr += chunk));
  child.stdin?.on('error', () => {});
  child.on('error', (error) => seen.events.push(['error', describe(error)]));
  const exited = new Promise((resolve) =>
    child.on('exit', (code, signal) => resolve(seen.events.push(['exit', code, signal]))),
  );
  const closed = once(child, 'close').catch(() => once(child, 'close'));
  child.on('close', (code, signal) => seen.events.push(['close', code, signal]));
  for (const [step, value] of steps) {
    if (step === 'wait') {
      await sleep(200);
    } else if (step === 'exit') {
      await exited;
    } else if (step === 'kill') {
      seen.steps.push(child.kill(value));
    } else if (step === 'end') {
      child.stdin.end();
    } else {
      const error = await new Promise((resolve) => child.stdin.write(value, resolve));
      seen.steps.push(error ? describe(error) : null);
    }
  }
  await closed;
  return seen;
};

const outcomes = [];
for (const command of cases) {
  outcomes.push(await Promise.race([run(command), sleep(8000, 'hangs')]));
}
process.stdout.write(JSON.stringify({ cases, outcomes }), () => process.exit(0));
