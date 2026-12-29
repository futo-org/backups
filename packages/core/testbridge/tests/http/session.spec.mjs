import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { openTwins } from '../../js/http.mjs';
import { SESSIONS, breakColumn, cookieOf, idOf, seedAccounts } from '../../js/seeds.mjs';

const [first, second, device, old, other] = SESSIONS;
const as = (session, extra) => ({ headers: { ...cookieOf(session.accessToken), ...extra } });

const REQUESTS = [
  [401, { path: '/api/sessions' }],
  [401, { path: '/api/sessions', headers: cookieOf('unknown') }],
  [401, { path: '/api/sessions', headers: { authorization: 'Bearer fbt_unknown' } }],
  [401, { path: '/api/sessions', headers: { cookie: 'yucca-access-token=%zz; a="b"' } }],
  [200, { path: '/api/sessions', ...as(first, { 'user-agent': 'Mozilla/5.0 Firefox/133.0' }) }],
  [200, { path: '/api/sessions', ...as(first, { 'user-agent': 'Mozilla/5.0 Firefox/133.0' }) }],
  [200, { path: '/api/sessions', ...as(first, { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }) }],
  [200, { path: '/api/sessions', ...as(device, { 'x-sdk-version': '1.2.3', 'x-host-app': 'immich' }) }],
  [200, { path: '/api/sessions', ...as(old, { 'x-request-id': 'given' }) }],
  [200, { path: '/api/sessions', method: 'HEAD', ...as(first) }],
  [404, { path: '/api/sessions', method: 'DELETE', ...as(first) }],
  [400, { path: '/api/sessions/no-uuid', method: 'DELETE', ...as(first) }],
  [400, { path: '/api/sessions/%zz', method: 'DELETE', ...as(first) }],
  [404, { path: `/api/sessions/${idOf(3, 99)}`, method: 'DELETE', ...as(first) }],
  [400, { path: `/api/sessions/${first.id}`, method: 'DELETE', ...as(first) }],
  [404, { path: `/api/sessions/${other.id}`, method: 'DELETE', ...as(first) }],
  [204, { path: `/api/sessions/${device.id}`, method: 'DELETE', ...as(first) }],
  [401, { path: '/api/sessions', ...as(device) }],
  [200, { path: '/api/sessions/others', method: 'DELETE', ...as(second) }],
  [401, { path: '/api/sessions', ...as(first) }],
  [200, { path: '/api/sessions/others', method: 'DELETE', ...as(second) }],
];

describe('the session controller', () => {
  let twins;

  beforeAll(async () => {
    twins = await openTwins('api', { seed: seedAccounts });
  });

  afterAll(() => twins?.close());

  it.each(REQUESTS)('answers %i to %j', async (status, request) => {
    const answer = await twins.compare(request);
    expect(answer.status).toBe(status);
  });

  it('fails in the guard and in the handler', async () => {
    const repairSessions = await breakColumn(twins.databases, 'sessions', 'accessToken');
    const inGuard = await twins.compare({ path: '/api/sessions', ...as(other) });
    await repairSessions();
    const repairConnections = await breakColumn(twins.databases, 'connections', 'type');
    const inHandler = await twins.compare({ path: '/api/sessions', ...as(other) });
    await repairConnections();
    expect([inGuard.status, inHandler.status]).toEqual([500, 500]);
    expect(inGuard.errors).toContain('ExceptionsHandler');
  });
});
