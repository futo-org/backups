import { describe, expect, it } from 'vitest';
import {
  accessOf,
  examplePath,
  expiryDate,
  toScopes,
} from './api-token-scopes';

describe('toScopes', () => {
  it('turns access levels into scopes and drops resources without access', () => {
    expect(
      toScopes({ repositories: 'write', billing: 'read', connections: 'none' }),
    ).toEqual(['repositories:write', 'billing:read']);
  });
});

describe('accessOf', () => {
  it('reports the highest level a token has on a resource', () => {
    expect(
      accessOf(['repositories:read', 'repositories:write'], 'repositories'),
    ).toBe('write');
    expect(accessOf(['billing:read'], 'billing')).toBe('read');
    expect(accessOf(['billing:read'], 'connections')).toBe('none');
  });
});

describe('examplePath', () => {
  it('picks a route the token can read', () => {
    expect(examplePath(['billing:read', 'connections:write'])).toBe(
      'connections',
    );
  });

  it('shows the Prometheus endpoint to a report-only token', () => {
    expect(examplePath(['metrics:write'])).toBe('metrics/prometheus');
  });

  it('has nothing to show for a token without readable scopes', () => {
    expect(examplePath([])).toBeUndefined();
  });
});

describe('expiryDate', () => {
  const now = new Date('2026-12-20T12:00:00Z');

  it('counts preset days from now', () => {
    expect(expiryDate('30', '', now)).toEqual(new Date('2027-01-19T12:00:00Z'));
  });

  it('never expires', () => {
    expect(expiryDate('never', '', now)).toBeNull();
  });

  it('ends a custom date at the end of that day in UTC', () => {
    expect(expiryDate('custom', '2027-03-01', now)).toEqual(
      new Date('2027-03-01T23:59:59.999Z'),
    );
  });

  it('rejects a custom date that is missing or past', () => {
    expect(expiryDate('custom', '', now)).toBeUndefined();
    expect(expiryDate('custom', '2026-01-01', now)).toBeUndefined();
  });
});
