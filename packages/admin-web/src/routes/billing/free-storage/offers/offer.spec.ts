import { describe, expect, it } from 'vitest';
import { discordIds, offerChanges, offerDate, offerStatus, upgradeSummary } from './offer';

describe('Discord offer recipients', () => {
  const first = '818547369012345678';
  const second = '123456789012345679';
  it('keeps long IDs intact and deduplicates mentions and pasted lists', () => {
    expect(discordIds(`<@&${first}>, ${second}\n${first}`, 'role')).toEqual([first, second]);
    expect(discordIds(`<@!${first}> <@${second}>`, 'user')).toEqual([first, second]);
    expect(discordIds('  ', 'role')).toEqual([]);
  });
  it('rejects the wrong kind of mention, invalid IDs and oversized audiences', () => {
    expect(discordIds(`<@${first}>`, 'role')).toBeNull();
    expect(discordIds(`<@&${first}>`, 'user')).toBeNull();
    expect(discordIds(`${first}, @everyone`, 'role')).toBeNull();
    expect(discordIds(Array.from({ length: 251 }, (_, i) => `123456789012345${100 + i}`).join(','), 'role')).toBeNull();
  });
});

describe('Offer status', () => {
  it('retains non-midnight expiry times on unrelated edits and uses UTC midnight for new dates', () => {
    const original = '2027-04-11T18:45:10.000Z';
    expect(offerDate('2027-04-11', original)?.toISOString()).toBe(original);
    expect(offerDate('2027-04-12', original)?.toISOString()).toBe('2027-04-12T00:00:00.000Z');
    expect(offerDate('', original)).toBeNull();
  });
  it('closes at the exact end time and records a staff closure separately', () => {
    const endsAt = '2027-04-01T00:00:00.000Z';
    const end = Date.parse(endsAt);
    expect(offerStatus({ endsAt, closedAt: null }, end - 1)).toBe('Open');
    expect(offerStatus({ endsAt, closedAt: null }, end)).toBe('Expired');
    expect(offerStatus({ endsAt: null, closedAt: endsAt }, end)).toBe('Closed');
  });
});

describe('Editing Discord offers', () => {
  const terms = {
    freeGigabytes: 500,
    requiresSubscription: false,
    keepMinimum: false,
    endsAt: null,
    roleIds: ['123456789012345678'],
    discordUserIds: [],
    name: 'Supporters',
    emailTemplate: null,
  };
  it('shows the credit amount and keeps the claim deadline separate from credit expiry', () => {
    const offer = { ...terms, isCredit: true, endsAt: '2027-04-01T00:00:00Z', creditExpiresAt: null };
    const changes = offerChanges(undefined, offer);
    expect(changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'Storage', after: '500 GB-months' }),
        expect.objectContaining({ field: 'Claims close (UTC)', after: '1 Apr 2027' }),
        expect.objectContaining({ field: 'Credits expire (UTC)', after: 'Never' }),
      ]),
    );
    expect(offerStatus({ ...offer, closedAt: null }, Date.parse(offer.endsAt))).toBe('Expired');
  });
  const claim = {
    ...terms,
    freeGigabytes: 250,
    creditId: null,
    entitlementId: 'grant',
    userId: 'account',
    email: null,
    discordUserId: '123456789012345678',
    claimedAt: '2026-12-01T00:00:00Z',
    revokedAt: null,
    storedBytes: 0,
  };
  it('only lists changed terms and shows changes between subscription modes', () => {
    expect(offerChanges(terms, terms)).toEqual([]);
    expect(offerChanges(terms, { ...terms, keepMinimum: true, requiresSubscription: true })).toEqual([
      { field: 'Subscription', before: 'No subscription', after: 'Base price applies' },
    ]);
  });
  it('explains why revoked, removed, expired, larger and differently billed grants are excluded', () => {
    const end = '2026-12-12T00:00:00Z';
    const claims = [
      claim,
      { ...claim, revokedAt: end },
      { ...claim, entitlementId: null },
      { ...claim, endsAt: end },
      { ...claim, freeGigabytes: 1000 },
      { ...claim, requiresSubscription: true },
    ];
    expect(upgradeSummary(claims, terms, Date.parse(end))).toEqual({
      eligible: 1,
      explanation: 'Excludes 5 claims (1 removed, 1 revoked, 1 expired, 2 with different terms).',
    });
  });
  it('allows an extension without reducing the allowance and protects permanent grants', () => {
    const dated = { ...claim, endsAt: '2027-02-01T00:00:00Z' };
    const next = { ...terms, freeGigabytes: 250, endsAt: '2027-03-01T00:00:00Z' };
    expect(upgradeSummary([dated, claim], next, Date.parse('2027-01-01')).eligible).toBe(1);
  });
});
