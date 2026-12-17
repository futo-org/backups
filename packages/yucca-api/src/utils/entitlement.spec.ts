import { EntitlementGrant, entitlementAt, entitlementDuring, entitlementEnd } from 'src/utils/entitlement.js';

const at = (iso: string) => new Date(iso);

const grant = (overrides: Partial<EntitlementGrant> = {}): EntitlementGrant => ({
  createdAt: at('2027-01-10T12:00:00.000Z'),
  endsAt: null,
  revokedAt: null,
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

describe('entitlementAt', () => {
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
