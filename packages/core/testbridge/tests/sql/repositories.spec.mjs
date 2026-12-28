import { ConnectionRepository as OriginalConnections } from '@oracle/repositories/connection.repository.ts';
import { RepositoryRepository as OriginalRepositories } from '@oracle/repositories/repository.repository.ts';
import { SessionRepository as OriginalSessions } from '@oracle/repositories/session.repository.ts';
import { ConnectionRepository } from 'src/repositories/connection.repository.js';
import { RepositoryRepository } from 'src/repositories/repository.repository.js';
import { SessionRepository } from 'src/repositories/session.repository.js';
import { compareRepositories } from '../../js/differential.mjs';

const at = new Date(1000);

const connection = {
  id: 'c1',
  userId: 'u1',
  type: 'immich',
  name: 'Immich',
  createdAt: at,
  lastSeenAt: null,
  clientName: 'Immich',
};

const counted = {
  id: 'c1',
  type: 'immich',
  name: 'Immich',
  createdAt: at,
  lastSeenAt: null,
  sizeBytes: '10',
  objectCount: null,
  billableBytes: '9007199254740993',
  repositoryCount: '1',
  sessionCount: '0',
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

const session = {
  id: 's1',
  userId: 'u1',
  accessToken: 'token',
  connectionId: null,
  kind: null,
  createdAt: at,
  lastSeenAt: null,
  lastSeenIp: null,
  userAgent: 'agent',
};

const activity = {
  id: 's1',
  kind: 'web',
  createdAt: at,
  lastSeenAt: null,
  lastSeenIp: null,
  userAgent: null,
  connectionId: 'c1',
  connectionName: 'Immich',
  connectionType: 'immich',
};

const audit = (repositories) =>
  repositories.map(({ id }) => ({ action: 'repository.delete', userId: 'u1', detail: { repository: { id } } }));

compareRepositories({
  Original: OriginalConnections,
  Ported: ConnectionRepository,
  rows: [connection, { ...connection, id: 'c2', lastSeenAt: at }],
  rowsOf: {
    getByUserWithRepositoryCounts: [counted, { ...counted, id: 'c2', lastSeenAt: at }],
    deleteWithRepositories: [repository, { ...repository, id: 'r2', worm: true }],
  },
  cases: {
    create: [[{ userId: 'u1', type: 'restic', name: "O'Brien" }]],
    getById: [['c1']],
    getByUser: [['u1']],
    getByUserWithRepositoryCounts: [['u1']],
    getByUserTypeClientName: [['u1', 'restic', 'laptop']],
    getOrCreateDefault: [['u1']],
    getOrCreateByType: [['u1', 'restic', 'laptop']],
    touchLastSeen: [['c1']],
    update: [['c1', { name: 'renamed' }]],
    delete: [['c1']],
    hasWriteOnceRepositories: [['c1']],
    deleteWithRepositories: [
      ['c1', audit],
      ['c1', () => []],
    ],
  },
});

compareRepositories({
  Original: OriginalRepositories,
  Ported: RepositoryRepository,
  rows: [repository],
  cases: {
    getByIds: [[['r1', 'r2']], [[]]],
    reparent: [[['r1', 'r2'], 'c2']],
    recordFinalMeterReadings: [[['r1', 'r2']]],
  },
});

compareRepositories({
  Original: OriginalSessions,
  Ported: SessionRepository,
  rows: [session],
  rowsOf: { getByUser: [{ id: 's1', userId: 'u1' }], getActivityByUser: [activity] },
  cases: {
    create: [
      [{ userId: 'u1', accessToken: 'token', kind: 'web' }],
      [{ userId: 'u1', connectionId: 'c1', accessToken: 'token', kind: 'device' }],
    ],
    getByUser: [['u1']],
    getActivityByUser: [['u1']],
    touch: [
      ['s1', { lastSeenIp: '::1', userAgent: 'agent' }],
      ['s1', { lastSeenIp: undefined, userAgent: null }],
    ],
    delete: [['s1']],
    deleteOwned: [['u1', 's1']],
    deleteOtherWebSessions: [['u1', 's1']],
    deleteByUser: [['u1']],
  },
});
