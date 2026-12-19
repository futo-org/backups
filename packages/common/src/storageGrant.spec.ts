import { describe, expect, it } from 'vitest';
import { storageGrantMessage } from './storageGrant.js';

describe('storage grant messages', () => {
  const grant = { freeGigabytes: 1500, requiresSubscription: false, keepMinimum: false, endsAt: null };

  it('keeps the same terms when selecting a thank-you message', () => {
    const generic = storageGrantMessage('generic', grant, false);
    const thanks = storageGrantMessage('thank_you', grant, false);
    expect(generic.subject).not.toBe(thanks.subject);
    expect(generic.intro).not.toBe(thanks.intro);
    expect({ ...generic, subject: thanks.subject, intro: thanks.intro }).toEqual(thanks);
    expect(thanks.allowance).toBe('1,500 GB of free storage');
  });

  it('displays a UTC expiry even when the input has an offset', () => {
    const endsAt = new Date('2028-01-01T02:00:00+02:00');
    expect(storageGrantMessage('generic', { ...grant, endsAt }, false).expires).toContain(
      '1 January 2028 at 00:00 UTC',
    );
  });

  it.each([false, true])('explains unlimited storage with keepMinimum=%s', (keepMinimum) => {
    const message = storageGrantMessage(
      'generic',
      { ...grant, freeGigabytes: null, requiresSubscription: true, keepMinimum },
      false,
    );
    expect(message.allowance).toBe(keepMinimum ? 'Unlimited storage at the base price' : 'Unlimited free storage');
    expect(message.terms).toContain('An active subscription is required');
    expect(message.terms).toContain(keepMinimum ? 'still pay the base price' : 'pay nothing for storage');
  });
});
