import { describe, expect, it } from 'vitest';
import { discordIds, offerStatus } from './offer';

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
  it('closes at the exact end time and records a staff closure separately', () => {
    const endsAt = '2027-04-01T00:00:00.000Z';
    const end = Date.parse(endsAt);
    expect(offerStatus({ endsAt, closedAt: null }, end - 1)).toBe('Open');
    expect(offerStatus({ endsAt, closedAt: null }, end)).toBe('Expired');
    expect(offerStatus({ endsAt: null, closedAt: endsAt }, end)).toBe('Closed');
  });
});
