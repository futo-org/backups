import {
  allowancesAt,
  entitlementAt,
  entitlementDuring,
  entitlementEnd,
  EntitlementGrant,
  waivesMinimum,
} from 'src/utils/entitlement.js';

const at = (iso: string) => new Date(iso);

const grant = (overrides: Partial<EntitlementGrant> = {}): EntitlementGrant => ({
  createdAt: at('2027-01-10T12:00:00.000Z'),
  endsAt: null,
  revokedAt: null,
  freeGigabytes: null,
  requiresSubscription: false,
  keepMinimum: false,
  ...overrides,
});

const during = (grants: EntitlementGrant[], from: string, until: string) =>
  entitlementDuring(grants, at(from), at(until));

describe('entitlementEnd', () => {
  it('never ends without an end date or a revocation', () => {
    expect(entitlementEnd(grant())).toBeNull();
  });

  it('ends at the end date', () => {
    expect(entitlementEnd(grant({ endsAt: at('2027-06-01T00:00:00.000Z') }))).toEqual(at('2027-06-01T00:00:00.000Z'));
  });

  it('ends at the revocation', () => {
    expect(entitlementEnd(grant({ revokedAt: at('2027-02-01T00:00:00.000Z') }))).toEqual(
      at('2027-02-01T00:00:00.000Z'),
    );
  });

  it('ends at whichever comes first', () => {
    expect(
      entitlementEnd(grant({ endsAt: at('2027-06-01T00:00:00.000Z'), revokedAt: at('2027-02-01T00:00:00.000Z') })),
    ).toEqual(at('2027-02-01T00:00:00.000Z'));
    expect(
      entitlementEnd(grant({ endsAt: at('2027-03-01T00:00:00.000Z'), revokedAt: at('2027-05-01T00:00:00.000Z') })),
    ).toEqual(at('2027-03-01T00:00:00.000Z'));
  });
});

describe('entitlementDuring', () => {
  it('is null without grants', () => {
    expect(during([], '2027-01-11T00:00:00.000Z', '2027-01-12T00:00:00.000Z')).toBeNull();
  });

  it('covers a day the grant is created on', () => {
    expect(during([grant()], '2027-01-10T00:00:00.000Z', '2027-01-11T00:00:00.000Z')).toEqual({ endsAt: null });
  });

  it('does not cover a day before the grant', () => {
    expect(during([grant()], '2027-01-09T00:00:00.000Z', '2027-01-10T00:00:00.000Z')).toBeNull();
  });

  it('does not cover a day starting exactly when the grant was created', () => {
    expect(during([grant()], '2027-01-09T12:00:00.000Z', '2027-01-10T12:00:00.000Z')).toBeNull();
  });

  it('covers the day the grant ends on', () => {
    const ending = grant({ endsAt: at('2027-02-01T10:00:00.000Z') });

    expect(during([ending], '2027-02-01T00:00:00.000Z', '2027-02-02T00:00:00.000Z')).toEqual({
      endsAt: at('2027-02-01T10:00:00.000Z'),
    });
  });

  it('does not cover a day starting exactly when the grant ends', () => {
    const ending = grant({ endsAt: at('2027-02-01T00:00:00.000Z') });

    expect(during([ending], '2027-02-01T00:00:00.000Z', '2027-02-02T00:00:00.000Z')).toBeNull();
  });

  it('does not cover a day after a revocation', () => {
    const revoked = grant({ revokedAt: at('2027-01-20T08:00:00.000Z') });

    expect(during([revoked], '2027-01-20T00:00:00.000Z', '2027-01-21T00:00:00.000Z')).toEqual({
      endsAt: at('2027-01-20T08:00:00.000Z'),
    });
    expect(during([revoked], '2027-01-21T00:00:00.000Z', '2027-01-22T00:00:00.000Z')).toBeNull();
  });

  it('prefers a grant that never ends', () => {
    const dated = grant({ endsAt: at('2027-06-01T00:00:00.000Z') });

    expect(during([dated, grant()], '2027-02-01T00:00:00.000Z', '2027-02-02T00:00:00.000Z')).toEqual({
      endsAt: null,
    });
    expect(during([grant(), dated], '2027-02-01T00:00:00.000Z', '2027-02-02T00:00:00.000Z')).toEqual({
      endsAt: null,
    });
  });

  it('prefers the grant that ends later', () => {
    const early = grant({ endsAt: at('2027-03-01T00:00:00.000Z') });
    const late = grant({ endsAt: at('2027-06-01T00:00:00.000Z') });

    expect(during([early, late], '2027-02-01T00:00:00.000Z', '2027-02-02T00:00:00.000Z')).toEqual({
      endsAt: at('2027-06-01T00:00:00.000Z'),
    });
    expect(during([late, early], '2027-02-01T00:00:00.000Z', '2027-02-02T00:00:00.000Z')).toEqual({
      endsAt: at('2027-06-01T00:00:00.000Z'),
    });
  });

  it('ignores a revoked grant that never ends', () => {
    const revoked = grant({ revokedAt: at('2027-01-15T00:00:00.000Z') });
    const dated = grant({ endsAt: at('2027-06-01T00:00:00.000Z') });

    expect(during([revoked, dated], '2027-02-01T00:00:00.000Z', '2027-02-02T00:00:00.000Z')).toEqual({
      endsAt: at('2027-06-01T00:00:00.000Z'),
    });
  });
});

describe('allowancesAt', () => {
  const now = at('2027-01-11T00:00:00Z');

  it('keeps a smaller waiver when the larger bonus retains the base price', () => {
    const bonus = grant({ freeGigabytes: 250, requiresSubscription: true, keepMinimum: true });
    const endsAt = at('2027-02-01T00:00:00Z');
    const free = grant({ freeGigabytes: 50, endsAt });
    for (const grants of [
      [free, bonus],
      [bonus, free],
    ]) {
      const { subscriberOnly } = allowancesAt(grants, now);
      expect(subscriberOnly).toMatchObject({
        keepMinimum: true,
        freeGigabytes: 250,
        minimumWaivedGigabytes: 50,
        minimumWaivedUntil: endsAt,
      });
      expect(waivesMinimum(50_000_000_000, subscriberOnly)).toBe(true);
      expect(waivesMinimum(50_000_000_001, subscriberOnly)).toBe(false);
    }
    expect(waivesMinimum(0, entitlementAt([bonus], now))).toBe(false);
  });

  it('prefers a waiver to a same-size bonus in either order', () => {
    const bonus = grant({ requiresSubscription: true, keepMinimum: true });
    const waived = grant({ requiresSubscription: true, endsAt: at('2027-02-01T00:00:00Z') });
    for (const grants of [
      [waived, bonus],
      [bonus, waived],
    ]) {
      expect(allowancesAt(grants, now).subscriberOnly).toEqual({ endsAt: waived.endsAt });
    }
  });

  it('does not advertise a subscription when the free allowance is at least as large', () => {
    const conditional = grant({ freeGigabytes: 50, requiresSubscription: true });
    for (const freeGigabytes of [50, 100, null]) {
      expect(allowancesAt([conditional, grant({ freeGigabytes })], now).subscriberOnly).toBeNull();
    }
  });

  it('falls back to the free allowance when a larger subscription discount expires', () => {
    const limited = grant({ freeGigabytes: 50 });
    const discount = grant({ requiresSubscription: true, endsAt: now });
    expect(allowancesAt([limited, discount], now)).toEqual({
      withoutSubscription: { freeGigabytes: 50, endsAt: null },
      subscriberOnly: null,
    });
  });
});

describe('entitlementAt', () => {
  it('uses the largest active allowance without stacking and falls back when it ends', () => {
    const small = grant({ freeGigabytes: 50 });
    const large = grant({ freeGigabytes: 100, endsAt: at('2027-02-01T00:00:00Z') });
    const now = at('2027-01-31T00:00:00Z');

    for (const grants of [
      [small, large],
      [large, small],
    ]) {
      expect(entitlementAt(grants, now)).toEqual({ endsAt: large.endsAt, freeGigabytes: 100 });
      expect(entitlementAt(grants, at('2027-02-01T00:00:00Z'))).toEqual({ endsAt: null, freeGigabytes: 50 });
      expect(entitlementAt([...grants, grant()], now)).toEqual({ endsAt: null });
      expect(entitlementAt([grant(), ...grants], now)).toEqual({ endsAt: null });
    }
  });

  it('is in force from creation until it ends', () => {
    const dated = grant({ endsAt: at('2027-02-01T00:00:00.000Z') });

    expect(entitlementAt([dated], at('2027-01-10T11:59:59.999Z'))).toBeNull();
    expect(entitlementAt([dated], at('2027-01-10T12:00:00.000Z'))).toEqual({ endsAt: at('2027-02-01T00:00:00.000Z') });
    expect(entitlementAt([dated], at('2027-01-31T23:59:59.999Z'))).toEqual({
      endsAt: at('2027-02-01T00:00:00.000Z'),
    });
    expect(entitlementAt([dated], at('2027-02-01T00:00:00.000Z'))).toBeNull();
  });

  it('is not in force once revoked', () => {
    const revoked = grant({ revokedAt: at('2027-01-20T00:00:00.000Z') });

    expect(entitlementAt([revoked], at('2027-01-19T00:00:00.000Z'))).toEqual({
      endsAt: at('2027-01-20T00:00:00.000Z'),
    });
    expect(entitlementAt([revoked], at('2027-01-20T00:00:00.000Z'))).toBeNull();
  });
});
