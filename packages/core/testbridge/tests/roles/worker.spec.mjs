import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { setTimeout as sleep } from 'node:timers/promises';
import { openTwins } from '../../js/http.mjs';
import { breakColumn } from '../../js/seeds.mjs';
import { CLUSTERS, REPOSITORIES, seedWorker } from '../../js/workerSeeds.mjs';

const STRIPE = 'https://api.stripe.com';
const RADOS = 'https://rgw.test';
const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Two minutes before the daily job. The database keeps its own time, so the day is the present one. */
const START = new Date().setUTCHours(0, 58, 0, 0);

const TOPOLOGY = JSON.stringify({
  schema_version: 1,
  default_site: 'eu',
  sites: [
    {
      ...{ code: 'eu', display_name: 'Europe', rest_url: 'https://rest.example.test', default_cluster: CLUSTERS[0] },
      clusters: CLUSTERS.map((code) => ({
        code,
        display_name: code,
        active: code === CLUSTERS[0],
        rgw_admin_endpoint: RADOS,
      })),
    },
  ],
});

const env = {
  STRIPE_SECRET_KEY: 'sk_test_1',
  STRIPE_WEBHOOK_SECRET: 'whsec_1',
  STRIPE_PRICE_ID: 'price_1',
  STRIPE_PUBLISHABLE_KEY: 'pk_test_1',
  BILLING_RETURN_URL: 'https://web.example.test/billing',
  BILLING_STARTS_AT: new Date(START - 7 * 24 * 60 * MINUTE).toISOString().slice(0, 10),
  RESEND_API_KEY: 're_key',
  RESEND_MIN_REQUEST_INTERVAL_MS: '0',
  EMAIL_UNSUBSCRIBE_SECRET: 'secret',
  EMAIL_POSTAL_ADDRESS: 'Street 1',
  RADOS_ACCESS_KEY_ID: 'access',
  RADOS_SECRET_ACCESS_KEY: 'secret',
};

const PRICE = {
  ...{ id: 'price_1', object: 'price', currency: 'usd', unit_amount: 500, unit_amount_decimal: '500' },
  ...{ product: { id: 'prod_1', object: 'product', unit_label: 'TB-month' }, recurring: { meter: 'mtr_1' } },
};
const METER = {
  ...{ id: 'mtr_1', object: 'billing.meter', event_name: 'storage', default_aggregation: { formula: 'last' } },
};
const ANSWERS = {
  '/v1/prices/price_1': PRICE,
  '/v1/billing/meters/mtr_1': METER,
  '/v1/billing/meter_events': { object: 'billing.meter_event' },
  '/v1/invoices': { object: 'list', data: [], has_more: false, url: '/v1/invoices' },
};
const answerAs = (response, status, body) =>
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

const stripe = (request, _body, response) => {
  const answer = ANSWERS[new URL(request.url, STRIPE).pathname];
  const missing = { error: { type: 'invalid_request_error', code: 'resource_missing', message: 'No such object' } };
  answerAs(response, answer ? 200 : 404, answer ?? missing);
};

/** Every ten minutes the sizes are read while an account is deleted. Without the pause, either could come first. */
const rados = async (request, _body, response) => {
  if (request.method === 'DELETE') {
    await sleep(200);
    return answerAs(response, 200, {});
  }
  const usage = (index) => ({ 'rgw.main': { num_objects: index, size_actual: (index + 1) * 1e12 } });
  answerAs(
    response,
    200,
    REPOSITORIES.map((bucket, index) => ({ bucket, usage: usage(index) })),
  );
};

describe('the worker', () => {
  let twins;
  let time = START;
  const effects = {};

  const advanceTo = async (next) => {
    time = next;
    twins.roles.forEach(({ setClock }) => setClock(time));
    const happened = await twins.expectSameEffects();
    for (const [name, value] of Object.entries(happened)) {
      effects[name] = `${effects[name] ?? ''}\n${[value].flat().join('\n')}`;
    }
    return happened;
  };

  beforeAll(async () => {
    twins = await openTwins('worker', {
      ...{ env, seed: seedWorker(START), services: { [STRIPE]: stripe, [RADOS]: rados } },
      ...{ files: { 'topology.dev.json': TOPOLOGY }, clock: START, quietMs: 400, hasTelemetry: true },
    });
  });

  afterAll(() => twins?.close());

  it('has started alike', async () => {
    const { rows, metrics } = await twins.expectSameEffects();
    expect(rows.join('\n')).toContain(REPOSITORIES[0]);
    expect(metrics).toContain('beta_invites_backed_up_accounts');
  });

  it('does nothing until a job is due', async () => {
    const { statements, logs } = await advanceTo(START + 29 * SECOND);
    expect([statements, logs.join('')]).toEqual([[], '']);
  });

  it('runs its jobs alike', async () => {
    for (let step = 1; step <= 25; step++) {
      await advanceTo(START + step * 30 * SECOND);
    }
  });

  it('runs a job once if the machine was asleep', async () => {
    await advanceTo(START + 3 * 60 * MINUTE + 200);
    await advanceTo(START + 3 * 60 * MINUTE + 5 * MINUTE);
  });

  it('reports a job that fails and runs it again', async () => {
    const repair = await breakColumn(twins.databases, 'tickets', 'expiresAt');
    const { errors } = await advanceTo(START + 4 * 60 * MINUTE + 2 * MINUTE);
    expect(errors).toMatch(/ERROR \[Scheduler\] .*"expiresAt" does not exist/);
    await repair();
    const { statements } = await advanceTo(START + 5 * 60 * MINUTE + 2 * MINUTE);
    expect(statements.join('\n')).toContain('delete from "tickets"');
  });

  it('has run every job', () => {
    expect(effects.requests).toContain('POST /emails/batch');
    expect(effects.requests).toContain('DELETE /admin/bucket');
    expect(effects.requests).toContain('GET /admin/bucket');
    expect(effects.requests).toContain('POST /v1/billing/meter_events');
    for (const tag of ['backup-overdue', 'billing-', 'storage-grant']) {
      expect(effects.requests).toContain(tag);
    }
    expect(effects.statements).toContain('delete from "tickets"');
    expect(effects.statements).toContain('"confirmedIp"');
    expect(effects.logs).toContain('Deleted account');
    expect(effects.metrics).toContain('billing_current_period_estimate');
  });
});
