import * as sdk from '@futo-org/backups-orchestrator-ui/sdk';
import { parse } from 'cookie';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { io, Socket } from 'socket.io-client';
import { waitForLog } from 'src/victoria-logs';

const baseUrl = `http://localhost:22676`;
sdk.defaults.baseUrl = baseUrl;
let socket: Socket;

const approveDeviceCode = async (userCode: string, verificationUri: string, sub: string) => {
  const approveUrl = new URL('/api/form/device', verificationUri);
  approveUrl.searchParams.set('user_code', userCode);
  approveUrl.searchParams.set('sub', sub);

  const response = await fetch(approveUrl);
  if (!response.ok) {
    throw new Error(`Failed to approve device code: ${response.status} ${await response.text()}`);
  }
};

const login = async () => {
  const backendCreated = waitForMessage('BackendCreate');

  const { deviceCode, userCode, verificationUri } = await sdk.futoBackupsConnectDeviceAuthorize();
  await approveDeviceCode(userCode, verificationUri, 'bar');

  const result = await sdk.futoBackupsConnectDeviceToken({ deviceCode });
  await backendCreated;

  return result;
};

const completeSessionDeviceLogin = async (sub: string) => {
  const { deviceCode, userCode, verificationUri } = await sdk.futoBackupsSessionDeviceAuthorize();
  await approveDeviceCode(userCode, verificationUri, sub);

  return sdk.futoBackupsSessionDeviceToken({ deviceCode });
};

type JobUpdate = { type: 'JobUpdate'; jobId: string; repositoryId: string; job: Partial<sdk.JobDto> };

const finishedJobs = new Map<string, { promise: Promise<JobUpdate>; resolve: (update: JobUpdate) => void }>();

const finishedJob = (jobId: string) => {
  let finished = finishedJobs.get(jobId);
  if (!finished) {
    let resolve!: (update: JobUpdate) => void;
    const promise = new Promise<JobUpdate>((resolver) => (resolve = resolver));
    finished = { promise, resolve };
    finishedJobs.set(jobId, finished);
  }

  return finished;
};

const jobFinished = (jobId: string) => finishedJob(jobId).promise;

const jobStarted = (repositoryId: string) =>
  new Promise<JobUpdate>((resolve) => {
    const listener = (msg: string) => {
      const payload = JSON.parse(msg);
      if (payload.type === 'JobUpdate' && payload.repositoryId === repositoryId && payload.job.status === 'running') {
        resolve(payload);
        socket.offAny(listener);
      }
    };

    socket.onAny(listener);
  });

beforeAll(async () => {
  await sdk.futoBackupsResetOrchestrator();

  socket = io(baseUrl, {
    path: '/api/futo-backups/socket.io',
    transports: ['websocket'],
  });

  socket.onAny((msg: string) => {
    const payload = JSON.parse(msg);
    if (payload.type === 'JobUpdate' && !['queued', 'running'].includes(payload.job.status ?? 'running')) {
      finishedJob(payload.jobId).resolve(payload);
    }
  });
});

afterAll(() => {
  socket.close();
});

const waitForMessage = (type: string) => {
  return new Promise((resolve) => {
    const listener = (msg: string) => {
      const payload = JSON.parse(msg);
      if (payload.type !== type) {
        return;
      }

      resolve(payload);
      socket.offAny(listener);
    };

    socket.onAny(listener);
  });
};

describe('Onboarding (before setup)', () => {
  it('should report onboarding has not been performed', async () => {
    await expect(sdk.futoBackupsOnboardingStatus()).resolves.toEqual({
      status: 'ready',
      hasTelemetry: 'none',
      requiresAuthentication: false,
      isAuthenticated: false,
      hasBackend: false,
      hasOnboardedKey: false,
      hasBackup: false,
      hasSchedule: false,
      hasSkippedExtraConfig: false,
    });
  });
});

describe('Auth', () => {
  it('provides an OIDC device flow code', async () => {
    await expect(sdk.futoBackupsConnectDeviceAuthorize()).resolves.toMatchObject({
      deviceCode: expect.any(String),
      userCode: expect.any(String),
      verificationUri: expect.any(String),
      expiresIn: expect.any(Number),
    });
  });

  it('reports pending until the device login is approved', async () => {
    const { deviceCode } = await sdk.futoBackupsConnectDeviceAuthorize();

    await expect(sdk.futoBackupsConnectDeviceToken({ deviceCode })).resolves.toEqual({ status: 'PENDING' });
  });

  it('fails a device code the provider does not know', async () => {
    await expect(sdk.futoBackupsConnectDeviceToken({ deviceCode: 'not-a-device-code' })).resolves.toEqual({
      status: 'FAILURE',
      reason: 'DEVICE_FLOW_FAILED',
    });
  });

  it('refuses to start a session device login before a backend is connected', async () => {
    await expect(sdk.futoBackupsSessionDeviceAuthorize()).rejects.toMatchObject({ status: 400 });
  });

  it('fails the session device login poll before a backend is connected', async () => {
    await expect(sdk.futoBackupsSessionDeviceToken({ deviceCode: 'not-a-device-code' })).resolves.toEqual({
      status: 'FAILURE',
      reason: 'NOT_CONNECTED',
    });
  });

  it('should log us in using IdP', async () => {
    await expect(login()).resolves.toEqual({ status: 'SUCCESS', backendId: expect.any(String) });
  }, 30_000);

  it('confirms the connected account through the session device login', async () => {
    await expect(completeSessionDeviceLogin('bar')).resolves.toEqual({ status: 'SUCCESS' });
  }, 30_000);

  it('rejects a different account in the session device login', async () => {
    await expect(completeSessionDeviceLogin('orchestration-api-intruder')).resolves.toEqual({
      status: 'FAILURE',
      reason: 'WRONG_ACCOUNT',
    });
  }, 30_000);

  it('rejects an invalid session token', async () => {
    await expect(sdk.futoBackupsCreateSession({ token: 'not-a-session-token' })).rejects.toMatchObject({ status: 401 });
  });

  it('returns 404 when creating a ticket for an unknown repository', async () => {
    await expect(
      sdk.futoBackupsCreateTicket({ action: 'repository.delete', repositoryId: randomUUID() }),
    ).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe('Backend', () => {
  it('lists yucca as active backend', async () => {
    await expect(sdk.futoBackupsGetBackends()).resolves.toEqual(
      expect.objectContaining({
        backends: [
          expect.objectContaining({
            id: expect.any(String),
            type: 'yucca',
            isOnline: true,
          }),
        ],
      }),
    );
  });
});

describe('Filesystem', () => {
  it('lists a directory with files and subdirectories', async () => {
    const workingDir = await mkdtemp(join(tmpdir(), 'fs-'));
    await writeFile(join(workingDir, 'a-file'), 'hi');
    await mkdir(join(workingDir, 'a-dir'));

    await expect(sdk.futoBackupsGetFileListing({ path: workingDir })).resolves.toEqual({
      parent: dirname(workingDir),
      path: workingDir,
      items: expect.arrayContaining([
        { path: join(workingDir, 'a-file'), isDirectory: false },
        { path: join(workingDir, 'a-dir'), isDirectory: true },
      ]),
    });
  });

  it('defaults to the filesystem root when no path is provided', async () => {
    await expect(sdk.futoBackupsGetFileListing()).resolves.toEqual(
      expect.objectContaining({
        path: sep,
        parent: sep,
        items: expect.any(Array),
      }),
    );
  });
});

describe('Integrations', () => {
  it('gets integrations', async () => {
    await expect(sdk.futoBackupsGetIntegrations()).resolves.toEqual(
      expect.not.objectContaining({
        immichIntegration: expect.anything(),
      }),
    );
  });
});

describe('Onboarding', () => {
  it('reports backend is present', async () => {
    await expect(sdk.futoBackupsOnboardingStatus()).resolves.toEqual(
      expect.objectContaining({
        hasBackend: true,
        hasOnboardedKey: false,
      }),
    );
  });

  it('provides a randomly generated key', async () => {
    await expect(sdk.futoBackupsCurrentRecoveryKey()).resolves.toEqual({
      recoveryKey: expect.stringMatching(/[a-f0-9]{64}/),
    });
  });

  it('imports a provided key', async () => {
    const recoveryKey = '0'.repeat(64);

    await sdk.futoBackupsImportRecoveryKey({
      recoveryKey,
    });

    await expect(sdk.futoBackupsCurrentRecoveryKey()).resolves.toEqual({ recoveryKey });
  });

  it('marks key as onboarded', async () => {
    await sdk.futoBackupsConfirmRecoveryKey();

    await expect(sdk.futoBackupsOnboardingStatus()).resolves.toEqual({
      status: 'ready',
      hasTelemetry: 'none',
      requiresAuthentication: false,
      isAuthenticated: false,
      hasBackend: true,
      hasOnboardedKey: true,
      hasBackup: false,
      hasSchedule: false,
      hasSkippedExtraConfig: false,
    });
  });

  it('skips extra config', async () => {
    await sdk.futoBackupsSkipOnboardingExtraConfig();

    await expect(sdk.futoBackupsOnboardingStatus()).resolves.toEqual({
      status: 'ready',
      hasTelemetry: 'none',
      requiresAuthentication: false,
      isAuthenticated: false,
      hasBackend: true,
      hasOnboardedKey: true,
      hasBackup: false,
      hasSchedule: false,
      hasSkippedExtraConfig: true,
    });
  });

  it('reports a bootstrap error to VictoriaLogs', async () => {
    const reportedAt = Date.now();

    await expect(sdk.futoBackupsReportError()).resolves.toEqual('');

    const record = await waitForLog(
      (entry: Record<string, unknown>) =>
        JSON.stringify(entry).includes('Bootstrap error') && Date.parse(String(entry._time)) >= reportedAt,
    );

    expect(JSON.stringify(record)).toContain('Bootstrap error');
  }, 60_000);
});

describe('Repository', () => {
  let repository: sdk.LocalRepositoryDto;

  beforeAll(async () => {
    ({ repository } = await sdk.futoBackupsCreateRepository({
      name: 'Test Repository',
      worm: false,
    }));
  });

  it('lists repositories', async () => {
    await expect(sdk.futoBackupsGetRepositories()).resolves.toEqual({
      repositories: expect.arrayContaining([
        expect.objectContaining({
          id: repository.id,
        }),
      ]),
    });
  });

  it('updates a repository and emits an event', async () => {
    const event = waitForMessage('RepositoryUpdate');

    await expect(sdk.futoBackupsUpdateRepository(repository.id, { name: 'Renamed Repository' })).resolves.toEqual({
      repository: expect.objectContaining({
        id: repository.id,
        name: 'Renamed Repository',
      }),
    });

    await expect(event).resolves.toEqual({
      type: 'RepositoryUpdate',
      repositoryId: repository.id,
      repository: expect.objectContaining({
        name: 'Renamed Repository',
      }),
    });
  });

  it('reconfigures the primary backend of a repository', async () => {
    const { repository: moved } = await sdk.futoBackupsCreateRepository({ name: 'Moved Repository', worm: false });
    const { backend } = await sdk.futoBackupsCreateLocalBackend({
      path: await mkdtemp(join(tmpdir(), 'reconfigure-')),
    });
    const primary = { id: backend.id, online: true, type: 'local' };

    const event = waitForMessage('RepositoryUpdate');

    await expect(
      sdk.futoBackupsReconfigureRepositoryPrimaryBackend(moved.id, { backendId: backend.id }),
    ).resolves.toEqual({
      repository: expect.objectContaining({
        id: moved.id,
        name: 'Moved Repository',
        backends: { primary, secondary: [] },
      }),
    });

    await expect(event).resolves.toEqual({
      type: 'RepositoryUpdate',
      repositoryId: moved.id,
      repository: expect.objectContaining({ backends: { primary, secondary: [] } }),
    });

    await expect(sdk.futoBackupsGetRepositories()).resolves.toEqual({
      repositories: expect.arrayContaining([
        expect.objectContaining({
          id: moved.id,
          backends: expect.objectContaining({ primary: expect.objectContaining({ id: backend.id }) }),
        }),
      ]),
    });
  });

  it('returns 404 when reconfiguring onto an unknown backend', async () => {
    await expect(
      sdk.futoBackupsReconfigureRepositoryPrimaryBackend(repository.id, { backendId: randomUUID() }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('returns 404 when reconfiguring an unknown repository', async () => {
    const { backend } = await sdk.futoBackupsCreateLocalBackend({
      path: await mkdtemp(join(tmpdir(), 'reconfigure-')),
    });

    await expect(
      sdk.futoBackupsReconfigureRepositoryPrimaryBackend(randomUUID(), { backendId: backend.id }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('creates a ticket that redirects to the identity provider', async () => {
    const { redirectTo } = await sdk.futoBackupsCreateTicket({
      action: 'repository.delete',
      repositoryId: repository.id,
    });

    expect(Object.fromEntries(new URL(redirectTo).searchParams)).toEqual(
      expect.objectContaining({
        state: expect.any(String),
        prompt: 'login',
        max_age: '0',
      }),
    );
  });

  it('creates a repository', async () => {
    const event = waitForMessage('RepositoryCreate');

    await expect(
      sdk.futoBackupsCreateRepository({
        name: 'My Repository',
        worm: false,
      }),
    ).resolves.toEqual({
      repository: expect.objectContaining({
        name: 'My Repository',
      }),
    });

    await expect(event).resolves.toEqual({
      type: 'RepositoryCreate',
      repository: expect.objectContaining({
        name: 'My Repository',
      }),
    });

    await expect(sdk.futoBackupsOnboardingStatus()).resolves.toEqual({
      status: 'ready',
      hasTelemetry: 'none',
      requiresAuthentication: false,
      isAuthenticated: false,
      hasBackend: true,
      hasOnboardedKey: true,
      hasBackup: true,
      hasSchedule: false,
      hasSkippedExtraConfig: true,
    });
  });

  it('creates a backup', async () => {
    const workingDir = await mkdtemp(join(tmpdir(), 'test-'));
    await writeFile(join(workingDir, 'test-file'), 'hi');

    await sdk.futoBackupsUpdateRepository(repository.id, {
      paths: [workingDir],
    });

    const updateEvent = waitForMessage('RepositoryUpdate');

    const { jobId } = await sdk.futoBackupsCreateBackup(repository.id);

    await expect(jobFinished(jobId)).resolves.toEqual({
      type: 'JobUpdate',
      jobId,
      repositoryId: repository.id,
      job: expect.objectContaining({
        status: 'complete',
        outcome: expect.objectContaining({ summary: expect.objectContaining({ type: 'backup' }) }),
      }),
    });

    await expect(updateEvent).resolves.toEqual({
      type: 'RepositoryUpdate',
      repositoryId: repository.id,
      repository: expect.objectContaining({
        metrics: expect.objectContaining({
          lastBackup: expect.any(String),
          sizeBytes: expect.any(Number),
        }),
      }),
    });
  }, 60_000);

  it('lists the jobs of a repository', async () => {
    await expect(sdk.futoBackupsGetJobs(repository.id)).resolves.toEqual({
      jobs: expect.arrayContaining([
        expect.objectContaining({
          id: expect.any(String),
          name: 'repository-backup',
          status: 'complete',
        }),
      ]),
    });
  });

  it('gets a single job by id', async () => {
    const { jobs } = await sdk.futoBackupsGetJobs(repository.id);
    const { id } = jobs.find((job) => job.name === 'repository-backup')!;

    await expect(sdk.futoBackupsGetJob(id)).resolves.toEqual(
      expect.objectContaining({
        id,
        repositoryId: repository.id,
        name: 'repository-backup',
        status: 'complete',
      }),
    );
  });

  it('downloads a job log', async () => {
    const { jobs } = await sdk.futoBackupsGetJobs(repository.id);
    const { id } = jobs.find((job) => job.name === 'repository-backup')!;

    const response = await fetch(`${baseUrl}/api/futo-backups/jobs/${id}/download`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^application\/jsonl/);
    expect(response.headers.get('content-disposition')).toBe(`attachment; filename="${id}.jsonl"`);

    const body = await response.text();
    const lines = body
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line));

    expect(lines).toEqual(expect.arrayContaining([expect.objectContaining({ message_type: 'summary' })]));
  });

  it('returns 404 when downloading the log of an unknown job', async () => {
    await expect(sdk.futoBackupsDownloadJobLog(randomUUID())).rejects.toMatchObject({ status: 404 });
  });

  it('list snapshots', async () => {
    await expect(sdk.futoBackupsGetSnapshots(repository.id)).resolves.toEqual({
      snapshots: expect.arrayContaining([
        expect.objectContaining({
          id: expect.any(String),
          time: expect.any(String),
        }),
      ]),
    });
  });

  it('lists snapshot contents', async () => {
    const {
      snapshots: [{ id }],
    } = await sdk.futoBackupsGetSnapshots(repository.id);

    await expect(sdk.futoBackupsGetSnapshotListing(repository.id, id)).resolves.toEqual({
      items: expect.any(Array),
      parent: '/',
      path: '/',
    });
  });

  it('restores a snapshot', async () => {
    const {
      snapshots: [{ id }],
    } = await sdk.futoBackupsGetSnapshots(repository.id);

    const { jobId } = await sdk.futoBackupsRestoreSnapshot(repository.id, id, {});

    await expect(jobFinished(jobId)).resolves.toMatchObject({ job: { status: 'complete' } });
  });

  it('deletes snapshot', async () => {
    const updateEvent = waitForMessage('RepositoryUpdate');

    const {
      snapshots: [{ id }],
    } = await sdk.futoBackupsGetSnapshots(repository.id);

    await sdk.futoBackupsForgetSnapshot(repository.id, id);

    await expect(updateEvent).resolves.toEqual({
      type: 'RepositoryUpdate',
      repositoryId: repository.id,
      repository: expect.objectContaining({
        metrics: expect.objectContaining({
          lastBackup: expect.any(String),
          sizeBytes: expect.any(Number),
        }),
      }),
    });
  });
});

describe('Snapshot browsing and restore', () => {
  let repository: sdk.LocalRepositoryDto;
  let snapshotId: string;
  let workingDir: string;

  // The timeout covers a real restic backup racing four other suites under
  // `jest --maxWorkers=3` for one orchestration API; at 60s this hook was the
  // most frequent e2e failure in CI.
  beforeAll(async () => {
    workingDir = await mkdtemp(join(tmpdir(), 'browse-'));
    await writeFile(join(workingDir, 'top-file'), 'top');
    await mkdir(join(workingDir, 'nested'));
    await writeFile(join(workingDir, 'nested', 'deep-file'), 'deep');

    ({ repository } = await sdk.futoBackupsCreateRepository({
      name: 'Browse Repository',
      worm: false,
      paths: [workingDir],
    }));

    const { jobId } = await sdk.futoBackupsCreateBackup(repository.id);
    await jobFinished(jobId);

    ({
      snapshots: [{ id: snapshotId }],
    } = await sdk.futoBackupsGetSnapshots(repository.id));
  }, 180_000);

  it('navigates into a subdirectory of a snapshot', async () => {
    await expect(sdk.futoBackupsGetSnapshotListing(repository.id, snapshotId, { path: workingDir })).resolves.toEqual({
      parent: dirname(workingDir),
      path: workingDir,
      items: expect.arrayContaining([
        { path: join(workingDir, 'top-file'), isDirectory: false },
        { path: join(workingDir, 'nested'), isDirectory: true },
      ]),
    });

    await expect(
      sdk.futoBackupsGetSnapshotListing(repository.id, snapshotId, { path: join(workingDir, 'nested') }),
    ).resolves.toEqual({
      parent: workingDir,
      path: join(workingDir, 'nested'),
      items: [{ path: join(workingDir, 'nested', 'deep-file'), isDirectory: false }],
    });
  });

  it('restores a snapshot into a target directory with an include filter', async () => {
    const target = await mkdtemp(join(tmpdir(), 'restore-target-'));
    const { jobId } = await sdk.futoBackupsRestoreSnapshot(repository.id, snapshotId, {
      target,
      include: [join(workingDir, 'nested', 'deep-file')],
    });

    await expect(jobFinished(jobId)).resolves.toMatchObject({ job: { status: 'complete' } });

    await expect(readFile(join(target, workingDir, 'nested', 'deep-file'), 'utf8')).resolves.toEqual('deep');
    await expect(readFile(join(target, workingDir, 'top-file'), 'utf8')).rejects.toThrow();
  }, 30_000);
});

describe('Schedule', () => {
  let repository: sdk.LocalRepositoryDto;
  let repository2: sdk.LocalRepositoryDto;
  let schedule: sdk.ScheduleDto;

  beforeAll(async () => {
    ({ repository } = await sdk.futoBackupsCreateRepository({
      name: 'Test Repository',
      worm: false,
    }));

    ({ repository: repository2 } = await sdk.futoBackupsCreateRepository({
      name: 'Test Repository',
      worm: false,
    }));

    ({ schedule } = await sdk.futoBackupsCreateSchedule({
      name: 'Schedule',
      cron: '* * * * *',
      repositories: [repository.id, repository2.id],
    }));
  }, 30_000);

  it('creates and deletes a schedule', async () => {
    const createEvent = waitForMessage('ScheduleCreate');
    const deleteEvent = waitForMessage('ScheduleDelete');

    const { schedule } = await sdk.futoBackupsCreateSchedule({
      name: 'My Schedule',
      cron: '* * * * *',
      repositories: [],
    });

    await expect(sdk.futoBackupsOnboardingStatus()).resolves.toEqual({
      status: 'ready',
      hasTelemetry: 'none',
      requiresAuthentication: false,
      isAuthenticated: false,
      hasBackend: true,
      hasOnboardedKey: true,
      hasBackup: true,
      hasSchedule: true,
      hasSkippedExtraConfig: true,
    });

    await expect(createEvent).resolves.toEqual({
      type: 'ScheduleCreate',
      schedule: expect.objectContaining({
        name: 'My Schedule',
      }),
    });

    await sdk.futoBackupsRemoveSchedule(schedule.id);

    await expect(deleteEvent).resolves.toEqual({
      type: 'ScheduleDelete',
      scheduleId: schedule.id,
    });
  });

  it('gets a list of schedules', async () => {
    await expect(sdk.futoBackupsGetSchedules()).resolves.toEqual({
      defaults: {
        daily: expect.stringMatching(/^\d+ 3 \* \* \*$/),
        weekly: expect.stringMatching(/^\d+ 3 \* \* [0-6]$/),
        monthly: expect.stringMatching(/^\d+ 3 \d+ \* \*$/),
      },
      tz: expect.any(String),
      schedules: expect.arrayContaining([
        expect.objectContaining({
          id: schedule.id,
        }),
      ]),
    });
  });

  it('updates schedule', async () => {
    const event = waitForMessage('ScheduleUpdate');

    await sdk.futoBackupsUpdateSchedule(schedule.id, {
      name: 'Updated Schedule',
      paused: true,
      repositories: [repository2.id, repository.id],
    });

    await expect(event).resolves.toEqual({
      type: 'ScheduleUpdate',
      scheduleId: schedule.id,
      schedule: expect.objectContaining({
        name: 'Updated Schedule',
        paused: true,
        repositories: [repository2.id, repository.id],
      }),
    });
  });

  it('removes and adds repository', async () => {
    const removeEvent = waitForMessage('ScheduleUpdate');
    await sdk.futoBackupsUpdateSchedule(schedule.id, { repositories: [repository2.id] });

    await expect(removeEvent).resolves.toEqual({
      type: 'ScheduleUpdate',
      scheduleId: schedule.id,
      schedule: expect.objectContaining({
        repositories: [repository2.id],
      }),
    });

    const addEvent = waitForMessage('ScheduleUpdate');
    await sdk.futoBackupsUpdateSchedule(schedule.id, {
      repositories: [repository2.id, repository.id],
    });

    await expect(addEvent).resolves.toEqual({
      type: 'ScheduleUpdate',
      scheduleId: schedule.id,
      schedule: expect.objectContaining({
        repositories: [repository2.id, repository.id],
      }),
    });
  });
});

describe('Reset & Restore', () => {
  let backedUpScheduleNames: string[];

  beforeAll(async () => {
    const {
      repository: { id: restoreRepositoryId },
    } = await sdk.futoBackupsCreateRepository({
      name: 'My Restore',
      worm: false,
      paths: [resolve(homedir(), '.yucca')],
    });

    const { jobId } = await sdk.futoBackupsCreateBackup(restoreRepositoryId);
    await expect(jobFinished(jobId)).resolves.toMatchObject({ job: { status: 'complete' } });

    const { schedules } = await sdk.futoBackupsGetSchedules();
    backedUpScheduleNames = schedules.map((schedule) => schedule.name);

    await sdk.futoBackupsResetOrchestrator();
    await login();
    await sdk.futoBackupsImportRecoveryKey({ recoveryKey: '0'.repeat(64) });
    await sdk.futoBackupsConfirmRecoveryKey();
  }, 60_000);

  it('inspects un-imported repositories', async () => {
    await expect(sdk.futoBackupsInspectRepositories()).resolves.toEqual({
      repositories: expect.arrayContaining([
        expect.objectContaining({
          id: expect.any(String),
          snapshots: expect.arrayContaining([
            expect.objectContaining({
              id: expect.any(String),
              time: expect.any(String),
            }),
          ]),
        }),
      ]),
    });
  }, 20_000);

  it('checks import repository', async () => {
    const { repositories } = await sdk.futoBackupsGetRepositories();
    const [unimported] = repositories;

    await expect(sdk.futoBackupsCheckImportRepository(unimported.id, unimported.backends!.primary.id)).resolves.toEqual(
      {
        readable: true,
      },
    );
  });

  it('reports a repository absent from a backend as not a repository', async () => {
    const { repositories } = await sdk.futoBackupsGetRepositories();
    const [unimported] = repositories;
    const path = await mkdtemp(join(tmpdir(), 'empty-backend-'));
    const { backend } = await sdk.futoBackupsCreateLocalBackend({ path });

    await expect(sdk.futoBackupsCheckImportRepository(unimported.id, backend.id)).resolves.toEqual({
      readable: false,
      reason: 'not-a-repository',
    });
  });

  it('imports a repository from backend', async () => {
    const { repositories } = await sdk.futoBackupsGetRepositories();
    const unimported = repositories.find((repository) => repository.name !== 'My Restore')!;

    const event = waitForMessage('RepositoryCreate');
    const { repository } = await sdk.futoBackupsImportRepository(unimported.id, unimported.backends!.primary.id);

    expect(repository.id).not.toEqual(unimported.id);
    expect(repository).toEqual(
      expect.objectContaining({
        id: expect.any(String),
        name: unimported.name,
      }),
    );

    await expect(event).resolves.toEqual({
      type: 'RepositoryCreate',
      repository: expect.objectContaining({
        id: repository.id,
      }),
    });
  }, 30_000);

  it('restores point from repository', async () => {
    await expect(sdk.futoBackupsGetSchedules()).resolves.toEqual(expect.objectContaining({ schedules: [] }));

    const { repositories } = await sdk.futoBackupsInspectRepositories();
    const restore = repositories.find((repository) => repository.name === 'My Restore')!;
    const [{ id: snapshotId }] = restore.snapshots!;

    const { jobId } = await sdk.futoBackupsRestoreFromPoint(restore.id, snapshotId, restore.backends!.primary.id, {
      yuccaConfig: resolve(homedir(), '.yucca'),
    });

    await expect(jobFinished(jobId)).resolves.toMatchObject({ job: { status: 'complete' } });

    const { schedules } = await sdk.futoBackupsGetSchedules();
    expect(schedules.map((schedule) => schedule.name)).toEqual(expect.arrayContaining(backedUpScheduleNames));
  }, 45_000);
});

describe('Repository deletion', () => {
  it('deletes a repository', async () => {
    const { repository } = await sdk.futoBackupsCreateRepository({
      name: 'Disposable Repository',
      worm: false,
    });

    const event = waitForMessage('RepositoryDelete');

    await sdk.futoBackupsDeleteRepository(repository.id);

    await expect(event).resolves.toEqual({
      type: 'RepositoryDelete',
      repositoryId: repository.id,
    });

    const { repositories } = await sdk.futoBackupsGetRepositories();
    const localRepositories = repositories.filter((repo) => repo.configuration !== undefined);

    expect(localRepositories).toEqual(expect.not.arrayContaining([expect.objectContaining({ id: repository.id })]));
  });
});

describe('Repository pruning', () => {
  let repository: sdk.LocalRepositoryDto;

  beforeAll(async () => {
    const workingDir = await mkdtemp(join(tmpdir(), 'prune-'));
    await writeFile(join(workingDir, 'test-file'), 'hi');

    ({ repository } = await sdk.futoBackupsCreateRepository({
      name: 'Prune Repository',
      worm: false,
      paths: [workingDir],
    }));

    await sdk.futoBackupsUpdateRepository(repository.id, {
      retentionPolicy: { keepLast: 1 },
    });

    const { jobId } = await sdk.futoBackupsCreateBackup(repository.id);
    await jobFinished(jobId);
  }, 60_000);

  it('prunes a repository according to its retention policy', async () => {
    const { jobId } = await sdk.futoBackupsPruneRepository(repository.id);

    await expect(jobFinished(jobId)).resolves.toMatchObject({ job: { status: 'complete' } });
  }, 30_000);

  it('rejects pruning a repository without a retention policy', async () => {
    const { repository: unconfigured } = await sdk.futoBackupsCreateRepository({
      name: 'No Retention Repository',
      worm: false,
    });

    await sdk.futoBackupsUpdateRepository(unconfigured.id, { retentionPolicy: null });

    await expect(sdk.futoBackupsPruneRepository(unconfigured.id)).rejects.toMatchObject({ status: 400 });
  });
});

describe('Job cancellation', () => {
  it('returns 404 when cancelling an unknown job', async () => {
    await expect(sdk.futoBackupsCancelJob(randomUUID())).rejects.toMatchObject({ status: 404 });
  });

  it('returns 400 when cancelling a job id that is not a uuid', async () => {
    await expect(sdk.futoBackupsCancelJob('does-not-exist')).rejects.toMatchObject({ status: 400 });
  });

  it('cancels an in-progress backup', async () => {
    const workingDir = await mkdtemp(join(tmpdir(), 'cancel-'));

    await writeFile(join(workingDir, 'payload'), randomBytes(64 * 1024 * 1024));

    const { repository } = await sdk.futoBackupsCreateRepository({
      name: 'Cancellable Repository',
      worm: false,
      paths: [workingDir],
    });

    const started = jobStarted(repository.id);

    const { jobId } = await sdk.futoBackupsCreateBackup(repository.id);
    await started;

    await sdk.futoBackupsCancelJob(jobId);

    await expect(jobFinished(jobId)).resolves.toMatchObject({ job: { status: 'cancelled' } });
    await expect(sdk.futoBackupsGetJob(jobId)).resolves.toMatchObject({ id: jobId, status: 'cancelled' });
  }, 120_000);
});

describe('Immich integration', () => {
  it('configures the immich integration', async () => {
    const event = waitForMessage('IntegrationUpdate');

    await sdk.futoBackupsConfigureImmichIntegration({
      name: 'Immich Backup',
      worm: false,
      cron: '* * * * *',
      dataFolders: ['upload'],
      backupConfiguration: false,
      libraries: ['all'],
    });

    await expect(event).resolves.toEqual({
      type: 'IntegrationUpdate',
      integrations: expect.objectContaining({
        immichIntegration: expect.objectContaining({
          id: expect.any(String),
          scheduleId: expect.any(String),
          configuration: expect.objectContaining({
            backupConfiguration: false,
            libraries: ['all'],
          }),
        }),
      }),
    });

    await expect(sdk.futoBackupsGetIntegrations()).resolves.toEqual(
      expect.objectContaining({
        immichIntegration: expect.objectContaining({
          configuration: expect.objectContaining({ libraries: ['all'] }),
        }),
      }),
    );
  });

  it('reports the immich backup status', async () => {
    const { immichIntegration } = await sdk.futoBackupsGetIntegrations();

    await expect(sdk.futoBackupsGetImmichBackupStatus()).resolves.toEqual(
      expect.objectContaining({
        integration: immichIntegration,
        repository: expect.objectContaining({ id: immichIntegration!.id }),
        backend: expect.objectContaining({ type: 'yucca' }),
        schedule: expect.objectContaining({ id: immichIntegration!.scheduleId }),
        databaseDump: { enabled: expect.any(Boolean), keepLastAmount: expect.any(Number) },
        databaseDumpWarningIgnored: false,
      }),
    );
  });

  it('configures the immich database dump', async () => {
    await sdk.futoBackupsConfigureImmichDatabaseDump({ enabled: false, keepLastAmount: 3 });

    await expect(sdk.futoBackupsGetImmichBackupStatus()).resolves.toEqual(
      expect.objectContaining({ databaseDump: { enabled: false, keepLastAmount: 3 } }),
    );
  });

  it('rejects a database dump retention below one', async () => {
    await expect(sdk.futoBackupsConfigureImmichDatabaseDump({ keepLastAmount: 0 })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('ignores the database dump warning', async () => {
    await sdk.futoBackupsIgnoreImmichDatabaseDumpWarning();

    await expect(sdk.futoBackupsGetImmichBackupStatus()).resolves.toEqual(
      expect.objectContaining({ databaseDumpWarningIgnored: true }),
    );
  });

  it('starts an immich rollback and sets the maintenance token cookie', async () => {
    const { immichIntegration } = await sdk.futoBackupsGetIntegrations();

    const response = await fetch(`${baseUrl}/api/futo-backups/integrations/immich/rollback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        repositoryId: immichIntegration!.id,
        snapshotId: 'rollback-snapshot',
        backupFileName: 'rollback.sql',
      }),
    });

    expect(response.status).toBe(201);
    expect(response.headers.getSetCookie().map((header) => parse(header))).toEqual([
      expect.objectContaining({
        immich_maintenance_token: `${immichIntegration!.id}:rollback-snapshot:rollback.sql`,
      }),
    ]);
  });
});

describe('Local backend', () => {
  it('creates a local backend', async () => {
    const path = await mkdtemp(join(tmpdir(), 'backend-'));

    const event = waitForMessage('BackendCreate');

    const { backend } = await sdk.futoBackupsCreateLocalBackend({ path });

    expect(backend).toEqual(
      expect.objectContaining({
        id: expect.any(String),
        type: 'local',
        isOnline: true,
      }),
    );

    await expect(event).resolves.toEqual({
      type: 'BackendCreate',
      backend: expect.objectContaining({ id: backend.id, type: 'local' }),
    });

    await expect(sdk.futoBackupsGetBackends()).resolves.toEqual(
      expect.objectContaining({
        backends: expect.arrayContaining([expect.objectContaining({ id: backend.id, type: 'local' })]),
      }),
    );
  });
});

describe('Telemetry', () => {
  let repository: sdk.LocalRepositoryDto;

  beforeAll(async () => {
    ({ repository } = await sdk.futoBackupsCreateRepository({
      name: 'Telemetry Repository',
      worm: false,
    }));

    const workingDir = await mkdtemp(join(tmpdir(), 'telemetry-'));
    await writeFile(join(workingDir, 'test-file'), 'hi');
    await sdk.futoBackupsUpdateRepository(repository.id, { paths: [workingDir] });

    await sdk.futoBackupsEnableTelemetry();
  }, 30_000);

  it('ships a structured backup log to VictoriaLogs', async () => {
    const { jobId } = await sdk.futoBackupsCreateBackup(repository.id);
    await jobFinished(jobId);

    const record = await waitForLog((entry: Record<string, unknown>) => {
      const blob = JSON.stringify(entry);
      return blob.includes('Running backup') && blob.includes(repository.id);
    });

    const blob = JSON.stringify(record);
    expect(blob).toContain('Running backup');
    expect(blob).toContain(repository.id);
  }, 60_000);
});
