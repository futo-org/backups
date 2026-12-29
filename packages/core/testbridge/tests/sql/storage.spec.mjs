import { BackupNotificationRepository as OriginalNotifications } from '@oracle/repositories/backupNotification.repository.ts';
import { ConnectionRepository as OriginalConnections } from '@oracle/repositories/connection.repository.ts';
import { ConnectionMetricsRepository as OriginalConnectionMetrics } from '@oracle/repositories/connectionMetrics.repository.ts';
import { MeterRepository as OriginalMeter } from '@oracle/repositories/meter.repository.ts';
import { RepositoryRepository as OriginalRepositories } from '@oracle/repositories/repository.repository.ts';
import { RepositoryMetricsRepository as OriginalMetrics } from '@oracle/repositories/repositoryMetrics.repository.ts';
import { RepositoryMetricsHistoryRepository as OriginalHistory } from '@oracle/repositories/repositoryMetricsHistory.repository.ts';
import { RepositoryScheduleRepository as OriginalSchedules } from '@oracle/repositories/repositorySchedule.repository.ts';
import { SupportLogSessionRepository as OriginalSupportLogs } from '@oracle/repositories/supportLogSession.repository.ts';
import { BackupNotificationRepository } from 'src/repositories/backupNotification.repository.js';
import { ConnectionRepository } from 'src/repositories/connection.repository.js';
import { ConnectionMetricsRepository } from 'src/repositories/connectionMetrics.repository.js';
import { MeterRepository } from 'src/repositories/meter.repository.js';
import { RepositoryRepository } from 'src/repositories/repository.repository.js';
import { RepositoryMetricsRepository } from 'src/repositories/repositoryMetrics.repository.js';
import { RepositoryMetricsHistoryRepository } from 'src/repositories/repositoryMetricsHistory.repository.js';
import { RepositoryScheduleRepository } from 'src/repositories/repositorySchedule.repository.js';
import { SupportLogSessionRepository } from 'src/repositories/supportLogSession.repository.js';
import { compareRepositories } from '../../js/differential.mjs';
import { recordingDatabase } from '../../js/recording.mjs';

const at = new Date(1000);
const later = new Date(Date.UTC(2026, 0, 1, 2, 3, 4, 567));
const guid = '00000000-0000-0000-0000-000000000001';
const audit = {
  action: 'repository.delete',
  userId: 'u1',
  detail: { ticket: { validAt: '2026-01-01T00:00:00.000Z' }, repository: { id: 'r1' } },
};

const repository = {
  id: 'r1',
  userId: 'u1',
  worm: false,
  name: 'Photos',
  siteCode: 'local',
  storageClusterCode: 'local-dev',
  connectionId: 'c1',
};

const details = {
  ...repository,
  connectionType: 'immich',
  metrics: {
    sizeBytes: 42,
    lastStarted: null,
    lastBackup: '2026-01-01T00:00:00.123456+00:00',
    lastBackupStatus: 'complete',
    lastBackupDuration: 12,
  },
  meter: { sizeBytes: 9_007_199_254_740_993, objectCount: 0, lastUpdated: null },
  schedule: { paused: false, overdueSince: null },
};

const withOwner = {
  id: 'r1',
  name: 'Photos',
  worm: true,
  siteCode: 'local',
  storageClusterCode: 'local-dev',
  connectionId: 'c1',
  connectionType: 'restic',
  user: { id: 'u1', name: 'Jo', email: 'jo@example.com', disabled: false },
  metrics: details.metrics,
};

const page = { limit: 2, sort: 'name', order: 'asc' };
const statuses = ['none', 'incomplete', 'complete', 'warn', 'failed', 'cancelled', 'skipped'];

compareRepositories({
  Original: OriginalRepositories,
  Ported: RepositoryRepository,
  rows: [details, { ...details, id: 'r2', schedule: null }],
  rowsOf: {
    getByIds: [repository, { ...repository, id: 'r2', worm: true }],
    list: ['r1', 'r2', 'r3'].map((id) => ({ ...withOwner, id })),
    getWithOwner: [withOwner],
    getStorageByUser: [{ id: 'r1', storageClusterCode: 'local-dev' }],
    getAll: [{ id: 'r1', userId: 'u1', siteCode: 'local', storageClusterCode: 'local-dev' }],
    statsByConnectionType: [{ connectionType: 'immich', count: '3', sizeBytes: '0' }],
    siteCodes: [{ siteCode: 'eu' }, { siteCode: 'local' }],
  },
  cases: {
    create: [
      [{ userId: 'u1', connectionId: 'c1', name: "O'Brien", worm: true, siteCode: 'local', storageClusterCode: 'x' }],
      [{ userId: 'u1', connectionId: 'c1', name: 'Photos' }],
      [{ userId: 'u1', connectionId: 'c1', name: 'Photos', worm: undefined, siteCode: undefined }],
      [{ id: guid, userId: 'u1', connectionId: 'c1', name: 'Photos', worm: false }],
    ],
    getStorageByUser: [['u1']],
    getAll: [[]],
    get: [['r1']],
    find: [[guid], ['AAAAAAAA-0000-0000-0000-00000000000F']],
    getByUser: [['u1']],
    list: [
      [page],
      [{ ...page, limit: 3 }],
      [{ ...page, limit: 4 }],
      [{ ...page, limit: 0 }],
      ...['name', 'size', 'lastBackup'].flatMap((sort) =>
        ['asc', 'desc'].flatMap((order) => [[{ limit: 1, sort, order }], [{ limit: 1, sort, order, cursor: 'r9' }]]),
      ),
      ...statuses.map((status) => [{ ...page, status }]),
      [{ ...page, worm: false }],
      [{ ...page, q: '' }],
      [{ ...page, q: String.raw`100%_a\b*` }],
      [
        {
          ...page,
          cursor: 'r9',
          userId: 'u1',
          q: 'jo',
          connectionType: 'restic',
          siteCode: 'local',
          worm: true,
          status: 'failed',
        },
      ],
      [{ ...page, cursor: undefined, userId: undefined, q: undefined, worm: undefined, status: undefined }],
    ],
    statsByConnectionType: [[]],
    siteCodes: [[]],
    getWithOwner: [['r1']],
    update: [
      ['r1', { name: 'renamed', worm: true }],
      ['r1', { worm: false }],
      ['r1', { name: undefined, worm: undefined }],
      ['r1', {}],
    ],
    disableWorm: [['r1', audit]],
    recordFinalMeterReadings: [[['r1', 'r2']], [[]]],
    delete: [['r1', audit]],
    getByIds: [[['r1', 'r2']], [[]]],
    reparent: [
      [['r1', 'r2'], 'c2'],
      [[], 'c2'],
    ],
  },
});

describe('RepositoryRepository.find', () => {
  const malformed = ['', 'r1', `${guid} `, `{${guid}}`, guid.replaceAll('-', ''), `${guid}\n`, 'g'.repeat(36)];

  it.each(malformed)('does not ask the database about %j', async (id) => {
    for (const Repository of [OriginalRepositories, RepositoryRepository]) {
      const { db, log } = recordingDatabase(() => [details]);
      expect(await new Repository(db).find(id)).toBeUndefined();
      expect(log).toEqual([]);
    }
  });
});

const metrics = {
  id: 'r1',
  sizeBytes: '9007199254740993',
  lastBackup: at,
  lastBackupDuration: 12,
  lastStarted: null,
  lastBackupStatus: 'warn',
  lastSuccessfulBackup: later,
};

compareRepositories({
  Original: OriginalMetrics,
  Ported: RepositoryMetricsRepository,
  rows: [metrics],
  cases: {
    save: [
      ['r1', { sizeBytes: 5 }],
      ['r1', { lastStarted: at, lastBackupStatus: 'incomplete' }],
      ['r1', { lastBackup: at, lastBackupDuration: 1.5, lastBackupStatus: 'complete', lastSuccessfulBackup: at }],
      ['r1', { sizeBytes: undefined, lastStarted: null }],
      ['r1', { sizeBytes: null }],
      ['r1', {}],
    ],
    get: [['r1']],
  },
});

const history = {
  id: 'h1',
  repositoryId: 'r1',
  createdAt: later,
  sizeBytes: null,
  started: at,
  backup: null,
  backupDuration: null,
  backupStatus: 'failed',
};

compareRepositories({
  Original: OriginalHistory,
  Ported: RepositoryMetricsHistoryRepository,
  rows: [history, { ...history, id: 'h2', createdAt: at }, { ...history, id: 'h3', createdAt: new Date(0) }],
  cases: {
    create: [
      [{ repositoryId: 'r1', started: at, backupStatus: 'incomplete' }],
      [{ repositoryId: 'r1', sizeBytes: 7 }],
      [{ repositoryId: 'r1', backup: null, backupStatus: 'skipped' }],
    ],
    recordOutcome: [
      [{ repositoryId: 'r1', backup: at, backupStatus: 'complete', backupDuration: 12 }],
      [{ repositoryId: 'r1', backupStatus: 'cancelled' }],
    ],
    list: [
      [{ repositoryId: 'r1', limit: 50 }],
      [{ repositoryId: 'r1', limit: 3 }],
      [{ repositoryId: 'r1', limit: 2, cursor: undefined }],
      [{ repositoryId: 'r1', limit: 1, cursor: '2026-02-03T04:05:06.789Z' }],
      [{ repositoryId: 'r1', limit: 1, cursor: '2026-02-03T04:05:06.789123+02:00' }],
      [{ repositoryId: 'r1', limit: 0 }],
    ],
  },
});

it('records an outcome in the transaction of the caller', async () => {
  const logs = [];
  for (const Repository of [OriginalHistory, RepositoryMetricsHistoryRepository]) {
    const { db, log } = recordingDatabase(() => [history]);
    const entry = { repositoryId: 'r1', backupStatus: 'complete' };
    await db.transaction().execute(async (trx) => {
      expect(await new Repository(trx).recordOutcome(entry)).toBe('failed');
    });
    logs.push(log);
  }
  expect(logs[1]).toEqual(logs[0]);
  expect(logs[0].filter((entry) => entry === 'begin')).toHaveLength(1);
});

const candidate = {
  repositoryId: 'r1',
  schedules: [
    { cron: '0 2 * * *', timezone: 'Europe/Paris' },
    { cron: '@daily', timezone: 'UTC' },
  ],
  graceSeconds: 60,
  scheduleUpdatedAt: later,
  overdueSince: null,
  repositoryName: 'Photos',
  connectionId: 'c1',
  connectionName: 'Immich',
  email: 'jo@example.com',
  lastSuccessfulBackup: at,
  lastStarted: null,
  lastBackup: null,
  lastBackupStatus: 'failed',
  onOverdue: null,
  overdueGraceHours: null,
};
const candidates = [candidate, { ...candidate, onOverdue: false, overdueGraceHours: 6, overdueSince: at }];

compareRepositories({
  Original: OriginalSchedules,
  Ported: RepositoryScheduleRepository,
  rows: [{ repositoryId: 'r1', overdueNotifiedAt: at }],
  rowsOf: {
    getOverdueCandidates: candidates,
    getUnannouncedOverdue: candidates,
    countAttemptsSince: [
      { backupStatus: 'skipped', count: '12' },
      { backupStatus: 'failed', count: '3' },
    ],
  },
  cases: {
    save: [
      ['r1', { schedules: candidate.schedules, paused: false, graceSeconds: 60 }],
      ['r1', { schedules: [], paused: true, graceSeconds: 0 }],
    ],
    getOverdueCandidates: [[]],
    getUnannouncedOverdue: [[]],
    countAttemptsSince: [['r1', at]],
    markOverdue: [['r1', at, later]],
    markAnnounced: [[['r1', 'r2']], [[]]],
    clearOverdue: [['r1']],
  },
});

it('does not report an unannounced overdue backup as announced', async () => {
  for (const Repository of [OriginalSchedules, RepositoryScheduleRepository]) {
    const { db } = recordingDatabase(() => [{ overdueNotifiedAt: null }]);
    expect(await new Repository(db).clearOverdue('r1')).toBe(false);
  }
});

const preferences = { onSuccess: true, onWarning: false, onFailure: true, frequency: 'change' };
const override = {
  id: 'c1',
  name: 'Immich',
  type: 'immich',
  ...preferences,
  onOverdue: true,
  overdueGraceHours: 12,
  reportsSchedule: true,
};
const noOverride = {
  id: 'c2',
  name: 'Laptop',
  type: 'restic',
  onSuccess: null,
  onWarning: null,
  onFailure: null,
  frequency: null,
  onOverdue: null,
  overdueGraceHours: null,
  reportsSchedule: false,
};
const updates = [
  preferences,
  { ...preferences, onOverdue: false, overdueGraceHours: 24 },
  { ...preferences, onOverdue: undefined, overdueGraceHours: 1 },
];

compareRepositories({
  Original: OriginalNotifications,
  Ported: BackupNotificationRepository,
  rows: [{ ...preferences, onOverdue: true, overdueGraceHours: 24 }],
  rowsOf: {
    getConnectionOverrides: [override, noOverride],
    getRecipient: [
      {
        repositoryName: 'Photos',
        connectionName: 'Immich',
        email: 'jo@example.com',
        disabled: true,
        onSuccess: null,
        onWarning: null,
        onFailure: false,
        frequency: 'every',
        onOverdue: null,
      },
    ],
  },
  cases: {
    getDefaults: [['u1']],
    saveDefaults: updates.map((update) => ['u1', update]),
    getConnectionOverrides: [['u1']],
    saveConnectionOverride: updates.map((update) => ['c1', update]),
    deleteConnectionOverride: [['c1']],
    getRecipient: [['r1']],
  },
});

compareRepositories({
  Original: OriginalConnectionMetrics,
  Ported: ConnectionMetricsRepository,
  rows: [
    { connectionId: 'c1', type: 'immich', sizeBytes: '9007199254740993', objectCount: '12', repositoryCount: '2' },
    { connectionId: 'c2', type: 'restic', sizeBytes: '0', objectCount: '0', repositoryCount: '0' },
  ],
  cases: {
    getRollups: [[]],
    upsert: [[{ connectionId: 'c1', sizeBytes: 1, objectCount: 2, billableBytes: 131_072.5, repositoryCount: 3 }]],
  },
});

const supportLog = {
  id: 's1',
  userId: 'u1',
  connectionId: null,
  jobId: 'j1',
  jobName: 'Photos',
  includesPaths: true,
  clientVersion: null,
  lineCount: '9007199254740993',
  byteCount: '12',
  batchCount: '0',
  droppedLineCount: '1',
  createdAt: at,
  lastBatchAt: null,
  finishedAt: later,
};
const newSupportLog = { userId: 'u1', connectionId: null, jobId: 'j1', jobName: 'Photos', includesPaths: false };
const stats = { lines: 1, bytes: 2, batches: 3, droppedLines: 0, finished: false };

compareRepositories({
  Original: OriginalSupportLogs,
  Ported: SupportLogSessionRepository,
  rows: [supportLog, { ...supportLog, id: 's2', connectionId: 'c1', clientVersion: '1.2.3' }],
  cases: {
    create: [
      [{ ...newSupportLog, connectionId: 'c1', clientVersion: '1.2.3' }],
      [{ ...newSupportLog, connectionId: null, clientVersion: null }],
      [{ ...newSupportLog, connectionId: undefined }],
    ],
    getById: [['s1']],
    getByUser: [['u1'], ['u1', 5], ['u1', undefined]],
    addStats: [
      ['s1', 'p1', stats],
      ['s1', 'p1', { ...stats, lastBatchAt: at, finished: true }],
      ['s1', 'p1', { ...stats, lastBatchAt: undefined, finished: true }],
    ],
  },
});

it('does not count a report twice', async () => {
  const logs = [];
  for (const Repository of [OriginalSupportLogs, SupportLogSessionRepository]) {
    const { db, log } = recordingDatabase((sql) => (sql.startsWith('insert') ? [] : [{ id: 's1' }]));
    expect(await new Repository(db).addStats('s1', 'p1', stats)).toBe('duplicate');
    logs.push(log);
  }
  expect(logs[1]).toEqual(logs[0]);
});

compareRepositories({
  Original: OriginalMeter,
  Ported: MeterRepository,
  rows: [],
  cases: { record: [['r1', { sizeBytes: 1024, objectCount: 3, storageClusterCode: 'local-dev' }]] },
});

const connection = {
  id: 'c1',
  userId: 'u1',
  type: 'immich',
  name: 'Immich',
  createdAt: at,
  lastSeenAt: null,
  clientName: 'Immich',
};

compareRepositories({
  Original: class extends OriginalConnections {},
  Ported: ConnectionRepository,
  rows: [connection],
  rowsOf: {
    getByUserWithRepositoryCounts: [
      {
        id: 'c1',
        type: 'immich',
        name: 'Immich',
        createdAt: at,
        lastSeenAt: later,
        sizeBytes: null,
        objectCount: null,
        billableBytes: null,
        repositoryCount: '0',
        sessionCount: '12',
      },
    ],
    deleteWithRepositories: [repository],
  },
  cases: {
    create: [[{ userId: 'u1', type: 'immich', name: '' }]],
    getById: [['']],
    getByUser: [['']],
    getByUserWithRepositoryCounts: [['']],
    getByUserTypeClientName: [['u1', 'immich', '']],
    getOrCreateDefault: [['']],
    getOrCreateByType: [['u1', 'unknown', '']],
    touchLastSeen: [['']],
    update: [
      ['c1', { name: '' }],
      ['c1', { name: undefined }],
      ['c1', {}],
    ],
    delete: [['']],
    hasWriteOnceRepositories: [['']],
    deleteWithRepositories: [
      ['c1', () => [audit, { ...audit, userId: null, detail: {} }]],
      [
        'c1',
        () => {
          throw new RangeError('no audit');
        },
      ],
    ],
  },
});
