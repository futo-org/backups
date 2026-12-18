import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ResticProxy, UNTHROTTLED } from './resticProxy.js';

const processGroup = async (pid: number) => {
  const { stdout } = await promisify(execFile)('ps', ['-o', 'pgid=', '-p', String(pid)]);
  return Number(stdout.trim());
};

describe(ResticProxy.name, () => {
  let bin: string;
  let path: string | undefined;

  beforeEach(async () => {
    bin = await mkdtemp(join(tmpdir(), 'restic-proxy-'));
    await writeFile(
      join(bin, 'restic-proxy'),
      `#!/bin/sh\necho '{"address":"127.0.0.1:1","port":1}' >&3\nexec cat <&3 >/dev/null\n`,
      { mode: 0o755 },
    );
    path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
  });

  afterEach(async () => {
    process.env.PATH = path;
    await rm(bin, { recursive: true, force: true });
  });

  it('starts restic-proxy in its own process group, out of reach of a signal to ours', async () => {
    const proxy = await ResticProxy.create('https://yucca.test/api', UNTHROTTLED);

    try {
      const pid = proxy.process.pid!;
      await expect(processGroup(pid)).resolves.toBe(pid);
      await expect(processGroup(process.pid)).resolves.not.toBe(pid);
    } finally {
      await proxy.stop();
    }
  });
});
