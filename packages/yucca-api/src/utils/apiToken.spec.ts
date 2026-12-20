import { ApiTokenScope } from 'src/enum.js';
import { hasScope, normalizeScopes } from 'src/utils/apiToken.js';

describe('hasScope', () => {
  it('grants an exact scope', () => {
    expect(hasScope([ApiTokenScope.RepositoriesRead], ApiTokenScope.RepositoriesRead)).toBe(true);
  });

  it('grants read through the matching write scope', () => {
    expect(hasScope([ApiTokenScope.RepositoriesWrite], ApiTokenScope.RepositoriesRead)).toBe(true);
  });

  it('does not grant write through read', () => {
    expect(hasScope([ApiTokenScope.RepositoriesRead], ApiTokenScope.RepositoriesWrite)).toBe(false);
  });

  it('does not grant another resource', () => {
    expect(hasScope([ApiTokenScope.ConnectionsWrite], ApiTokenScope.RepositoriesRead)).toBe(false);
  });
});

describe('normalizeScopes', () => {
  it('dedupes and orders scopes', () => {
    expect(normalizeScopes([ApiTokenScope.BillingRead, ApiTokenScope.AccountRead, ApiTokenScope.BillingRead])).toEqual([
      ApiTokenScope.AccountRead,
      ApiTokenScope.BillingRead,
    ]);
  });
});
