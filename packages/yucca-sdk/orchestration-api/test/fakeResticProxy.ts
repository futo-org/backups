import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { SpeedTestResultDto } from '../src/dto/speedTest.dto.js';
import { ResticProxyPool } from '../src/proxy/resticProxyPool.js';

export type FakeResticProxyCall = { command: string; args: string[]; env: Record<string, string>; pid: number };

export const fakeResticProxyResult = JSON.parse(
  readFileSync(join(import.meta.dirname, 'speedTestResult.json'), 'utf8'),
) as SpeedTestResultDto;

export function installFakeResticProxy() {
  const original = { ...process.env };
  const directory = mkdtempSync(join(tmpdir(), 'fake-restic-proxy-'));
  const callsPath = join(directory, 'calls.jsonl');

  process.env.PATH = [join(import.meta.dirname, 'bin'), original.PATH].join(delimiter);
  process.env.FAKE_RESTIC_PROXY_CALLS = callsPath;
  ResticProxyPool.available = undefined;

  return {
    play(scenario: string, reason = '') {
      process.env.FAKE_RESTIC_PROXY = scenario;
      process.env.FAKE_RESTIC_PROXY_REASON = reason;
    },
    calls(): FakeResticProxyCall[] {
      if (!existsSync(callsPath)) {
        return [];
      }

      return readFileSync(callsPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as FakeResticProxyCall);
    },
    uninstall() {
      process.env = original;
      ResticProxyPool.available = undefined;
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

export const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
