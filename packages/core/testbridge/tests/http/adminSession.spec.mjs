import { JwtRepository } from '@common/server/jwt';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import process from 'node:process';
import { openTwins } from '../../js/http.mjs';
import { SESSIONS, breakColumn, idOf, seedAccounts } from '../../js/seeds.mjs';

const [first, second, device] = SESSIONS;
const jwt = new JwtRepository({
  es256PrivateKey: process.env.JWT_PRIVATE_KEY,
  hybridPrivateKey: process.env.JWT_HYBRID_PRIVATE_KEY,
  expiresIn: '1h',
});
const cli = { authorization: `Bearer ${jwt.sign({ sub: 'staff' }, { audience: 'yucca-admin-cli' })}` };
const remove = (id, headers) => ({ path: `/api/session/${id}`, method: 'DELETE', headers });

const REQUESTS = [
  [401, remove(first.id)],
  [401, remove(first.id, { cookie: 'yucca-admin-sub=staff' })],
  [401, remove(first.id, { authorization: 'Bearer nothing' })],
  [204, remove(first.id, cli)],
  [204, remove(first.id, cli)],
  [204, remove(idOf(3, 99), { ...cli, 'x-request-id': 'given' })],
  [500, remove('no-uuid', cli)],
  [404, { path: '/api/session', method: 'DELETE', headers: cli }],
  [404, { path: `/api/session/${first.id}`, headers: cli }],
];

describe('the admin session controller', () => {
  let twins;
  let tokens;

  beforeAll(async () => {
    twins = await openTwins('admin', { seed: seedAccounts });
    tokens = await Promise.all(twins.providers.map(({ signIn }) => signIn('staff')));
  });

  afterAll(() => twins?.close());

  it.each(REQUESTS)('answers %i to %j', async (status, request) => {
    const answer = await twins.compare(request);
    expect(answer.status).toBe(status);
  });

  it('asks the identity provider who a cookie belongs to', async () => {
    const as = (sub) => (side) =>
      remove(second.id, { cookie: `yucca-admin-sub=${sub}; yucca-admin-access-token=${tokens[side]}` });
    const stranger = await twins.compare(as('stranger'), { except: ['errors'] });
    const staff = await twins.compare(as('staff'));
    expect([stranger.status, staff.status]).toEqual([500, 204]);
    expect(staff.requests.join()).toContain('/me');
  });

  it('fails in the handler', async () => {
    const repair = await breakColumn(twins.databases, 'sessions', 'id');
    const { status } = await twins.compare(remove(device.id, cli));
    await repair();
    expect(status).toBe(500);
  });
});
