import { SessionService, yuccaWellKnown } from '@futo-org/backups-orchestrator-api';
import express from 'express';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { deviceDashboard, deviceLimits, runDevices } from './dist/devices.js';

test('embedded service follows host account changes without storing its session', { timeout: 45000 }, async (t) => {
  const dir = await mkdtemp('/tmp/device-session-');
  const app = express();
  const { JwtService } = createRequire(import.meta.resolve('@futo-org/backups-orchestrator-api'))('@nestjs/jwt');
  const secret = randomBytes(32);
  let owner = { type: 'yucca', userId: 'first', accessToken: 'synthetic-1' };
  let requireSession = true;
  const sessions = new SessionService(
    { getSessionSecret: async () => secret },
    { get: () => ({ requireSession }) },
    { getBackend: async () => (owner ? { configuration: owner } : undefined) },
    new JwtService(),
  );
  await writeFile(
    join(dir, 'state.json'),
    JSON.stringify({
      Account: { ID: 'first' },
      Unlocked: { 'first-repo': 'test-only' },
    }),
    { mode: 0o600 },
  );
  app.use('/devices', deviceDashboard(dir, sessions));
  app.get(['/api/auth', '/api/repository'], (req, res) => {
    if (!owner || req.headers.cookie !== 'yucca-access-token=' + owner.accessToken) {
      res.sendStatus(401);
      return;
    }
    res.json(
      req.path === '/api/auth'
        ? { id: owner.userId }
        : {
            repositories: [
              { id: owner.userId + '-repo', name: 'FUTO Devices test' },
              { id: 'folder', name: 'Files' },
            ],
          },
    );
  });
  const http = app.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const origin = 'http://127.0.0.1:' + http.address().port;
  let offline = false;
  let attempts = 0;
  t.mock.method(yuccaWellKnown, 'get', async () => {
    attempts++;
    if (offline) throw Error('metadata temporarily unavailable');
    return { api_root: origin + '/api' };
  });
  let connections = 2;
  let throttle = { bytesPerSec: 524288, quietHours: '22:00-07:00' };
  const config = {
    getResticOptions: async () => ({ connections, packSizeMib: 8 }),
    getThrottle: async () => throttle,
  };
  const stop = runDevices(dir, config, sessions);
  t.after(async () => {
    stop();
    http.close();
    for (let i = 0; i < 100 && existsSync(join(dir, 'dashboard.sock')); i++) await delay(20);
    await rm(dir, { recursive: true, force: true });
  });
  const valid = 'sdk-session=' + (await sessions.issue('first'));
  const state = async (cookie = valid) =>
    fetch(origin + '/devices/api/state', {
      method: 'POST',
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        Origin: origin,
        'Content-Type': 'application/json',
        'X-Futo-Devices': '1',
        'X-Futo-Device-Owner': 'first',
      },
      body: '{}',
    });
  const waitForOwner = async (user) => {
    for (let i = 0; i < 90; i++) {
      const res = await state();
      if (res.status === 200) {
        const data = await res.json();
        assert.equal(data.managed, true);
        assert.doesNotMatch(JSON.stringify(data), /synthetic-/);
        if (data.signedIn === !!user && data.account.ID === user) {
          assert.deepEqual(
            (data.account.Repositories ?? []).map((r) => r.ID),
            user ? [user + '-repo'] : [],
          );
          return data;
        }
      } else {
        assert.equal(res.status, 503);
        await res.text();
      }
      await delay(100);
    }
    assert.fail('Device service did not follow host account');
  };
  for (const cookie of ['', 'sdk-session=invalid', 'sdk-session=' + (await sessions.issue('other'))]) {
    assert.equal((await state(cookie)).status, 401);
  }
  assert.equal((await waitForOwner('first')).unlocked['first-repo'], true);
  const poll = async () => {
    const initial = attempts;
    for (let i = 0; i < 60 && attempts === initial; i++) await delay(100);
    assert.ok(attempts > initial);
  };
  assert.deepEqual(await deviceLimits(config), { connections: 2, packSizeMib: 8, throttle });
  connections = 4;
  throttle = undefined;
  await poll();
  assert.deepEqual(await deviceLimits(config), { connections: 4, packSizeMib: 8, throttle: { bytesPerSec: 0 } });
  assert.equal((await waitForOwner('first')).unlocked['first-repo'], true);
  offline = true;
  await poll();
  await poll();
  assert.equal((await waitForOwner('first')).unlocked['first-repo'], true);
  offline = false;
  await poll();
  assert.equal((await waitForOwner('first')).unlocked['first-repo'], true);
  assert.doesNotMatch(await readFile(join(dir, 'state.json'), 'utf8'), /synthetic-/);
  owner = { type: 'yucca', userId: 'second', accessToken: 'synthetic-2' };
  assert.equal((await state()).status, 401);
  requireSession = false;
  const switching = await state();
  if (switching.ok) assert.notEqual((await switching.json()).account.ID, 'first');
  else assert.equal(switching.status, 503);
  await waitForOwner('second');
  owner = undefined;
  await waitForOwner('');
  assert.doesNotMatch(await readFile(join(dir, 'state.json'), 'utf8'), /synthetic-/);
});
