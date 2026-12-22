import { type ConfigRepository, type SessionService, yuccaWellKnown } from '@futo-org/backups-orchestrator-api';
import type { Request, Response } from 'express';
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { join } from 'node:path';

const assets = new Set(['/', '/app.js', '/style.css', '/mark.svg', '/dm-sans.woff2', '/FONT-LICENSE.txt']);
const actions = new Set(['/api/state', '/api/action', '/download']);
type Sessions = Pick<SessionService, 'isEnabled' | 'cloudConfiguration' | 'fromCookieHeader'>;

export const deviceDashboard = (dir: string, sessions: Sessions) => async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const path = req.path;
  if (!(req.method === 'GET' && assets.has(path)) && !(req.method === 'POST' && actions.has(path))) {
    res.sendStatus(404);
    return;
  }

  const origin = req.headers.origin;
  if (req.method === 'POST' && origin !== 'https://' + req.headers.host && origin !== 'http://' + req.headers.host) {
    res.sendStatus(403);
    return;
  }

  const owner = await sessions.cloudConfiguration();
  if (sessions.isEnabled() && (!owner || !(await sessions.fromCookieHeader(req.headers.cookie, owner)))) {
    res.status(401).send('Sign in to FUTO Backups to use iPhone and iPad backups.');
    return;
  }

  const upstream = request(
    {
      socketPath: join(dir, 'dashboard.sock'),
      hostname: '127.0.0.1',
      path,
      method: req.method,
      headers: {
        host: '127.0.0.1:8765',
        'content-type': req.headers['content-type'] ?? '',
        'x-futo-device-owner': owner?.userId ?? '',
        'x-futo-devices': req.get('x-futo-devices') ?? '',
      },
    },
    (response) => {
      const headers = path === '/' ? { ...response.headers, 'referrer-policy': 'same-origin' } : response.headers;
      res.writeHead(response.statusCode ?? 502, headers);
      response.on('error', () => res.destroy());
      response.pipe(res);
    },
  );
  upstream.on('error', () => {
    if (res.headersSent) {
      res.destroy();
    } else {
      res.status(503).send('Device backups are unavailable. Check the device service and reload this page.');
    }
  });
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
};

export const deviceAccount = async (sessions: Pick<SessionService, 'cloudConfiguration'>) => {
  const owner = await sessions.cloudConfiguration();
  if (!owner?.accessToken) {
    return {};
  }
  const { api_root: root } = await yuccaWellKnown.get();
  return { token: owner.accessToken, root, owner: owner.userId };
};

type TransferConfig = Pick<ConfigRepository, 'getResticOptions' | 'getThrottle'>;

export const deviceLimits = async (config: TransferConfig) => {
  const [options, throttle] = await Promise.all([
    config.getResticOptions({ siteCode: null, storageClusterCode: null }),
    config.getThrottle(),
  ]);
  return { ...options, throttle: throttle ?? { bytesPerSec: 0 } };
};

export const runDevices = (dir: string, config: TransferConfig, sessions: Sessions) => {
  let stopped = false;
  let child: ReturnType<typeof spawn> | undefined;
  let retry: NodeJS.Timeout | undefined;
  const start = () => {
    if (stopped) {
      return;
    }
    child = spawn('/usr/local/bin/devices', ['embedded'], {
      env: {
        PATH: '/usr/local/bin:/usr/bin:/bin',
        HOME: dir,
        TZ: process.env.TZ,
        FUTO_DEVICE_DIR: dir,
        FUTO_DEVICE_KEY_DIR: process.env.FUTO_DEVICE_KEY_DIR,
        FUTO_CACHE_LIMIT_BYTES: process.env.FUTO_CACHE_LIMIT_BYTES,
        FUTO_CACHE_RESERVE_BYTES: process.env.FUTO_CACHE_RESERVE_BYTES,
        GOMEMLIMIT: process.env.GOMEMLIMIT,
        GOMAXPROCS: process.env.GOMAXPROCS,
      },
      stdio: ['pipe', 'ignore', 'inherit'],
    });
    const service = child;
    let timer: NodeJS.Timeout | undefined;
    let configured = false;
    const sync = async () => {
      const [account, limits] = await Promise.all([
        deviceAccount(sessions).catch(() => null),
        deviceLimits(config).catch(() => null),
      ]);
      if (stopped || child !== service || !service.stdin?.writable) {
        return;
      }
      if (limits) {
        service.stdin.write(JSON.stringify({ limits }) + '\n');
        configured = true;
      }
      if (account && (configured || !('token' in account))) {
        service.stdin.write(JSON.stringify(account) + '\n');
      }
      timer = setTimeout(() => void sync(), 3000);
    };
    service.stdin?.on('error', () => service.kill('SIGTERM'));
    void sync();
    child.on('error', () => console.error('Could not start the device backup service.'));
    child.once('close', () => {
      clearTimeout(timer);
      child = undefined;
      if (!stopped) {
        retry = setTimeout(start, 10_000);
      }
    });
  };
  start();
  return () => {
    stopped = true;
    clearTimeout(retry);
    child?.kill('SIGTERM');
  };
};
