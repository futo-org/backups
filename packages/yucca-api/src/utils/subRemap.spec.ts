import { parseSubMappings, planSubRemap, remapSubs, reverseSubMappings } from 'src/utils/subRemap.js';

const createStore = (subs: string[]) => {
  const store = {
    subs: [...subs],
    getAllSubs: () => Promise.resolve([...store.subs]),
    updateSub: (from: string, to: string) => {
      store.subs = store.subs.map((sub) => (sub === from ? to : sub));
      return Promise.resolve();
    },
  };
  return store;
};

describe('parseSubMappings', () => {
  it('accepts a list of from/to pairs', () => {
    expect(parseSubMappings([{ from: '1', to: 'user_a' }])).toEqual([{ from: '1', to: 'user_a' }]);
  });

  it.each([
    [{ from: '1', to: 'user_a' }],
    [[{ from: '1' }]],
    [[{ from: '', to: 'user_a' }]],
    [
      [
        { from: '1', to: 'user_a' },
        { from: '1', to: 'user_b' },
      ],
    ],
    [
      [
        { from: '1', to: 'user_a' },
        { from: '2', to: 'user_a' },
      ],
    ],
    [
      [
        { from: '1', to: 'user_a' },
        { from: 'user_a', to: '2' },
      ],
    ],
  ])('rejects %j', (input) => {
    expect(() => parseSubMappings(input)).toThrow();
  });
});

describe('reverseSubMappings', () => {
  it('swaps from and to', () => {
    expect(reverseSubMappings([{ from: '1', to: 'user_a' }])).toEqual([{ from: 'user_a', to: '1' }]);
  });
});

describe('planSubRemap', () => {
  it('classifies every mapping and existing sub', () => {
    const mappings = [
      { from: '1', to: 'user_a' },
      { from: '2', to: 'user_b' },
      { from: '3', to: 'user_c' },
      { from: '4', to: 'user_d' },
    ];

    expect(planSubRemap(mappings, ['1', 'user_b', '4', 'user_d', '9'])).toEqual({
      updates: [{ from: '1', to: 'user_a' }],
      alreadyRemapped: 1,
      unused: 1,
      unmapped: ['9'],
      conflicts: [{ from: '4', to: 'user_d' }],
    });
  });

  it('is empty when nothing exists', () => {
    expect(planSubRemap([], [])).toEqual({ updates: [], alreadyRemapped: 0, unused: 0, unmapped: [], conflicts: [] });
  });
});

describe('remapSubs', () => {
  const mappings = [
    { from: '1', to: 'user_a' },
    { from: '2', to: 'user_b' },
  ];

  it('changes nothing without apply', async () => {
    const store = createStore(['1', '2']);

    const plan = await remapSubs(store, mappings, { apply: false, allowUnmapped: false });

    expect(plan.updates).toHaveLength(2);
    expect(store.subs).toEqual(['1', '2']);
  });

  it('rewrites mapped subs on apply', async () => {
    const store = createStore(['1', '2']);

    await remapSubs(store, mappings, { apply: true, allowUnmapped: false });

    expect(store.subs).toEqual(['user_a', 'user_b']);
  });

  it('is idempotent', async () => {
    const store = createStore(['1', '2']);

    await remapSubs(store, mappings, { apply: true, allowUnmapped: false });
    const plan = await remapSubs(store, mappings, { apply: true, allowUnmapped: false });

    expect(plan.updates).toHaveLength(0);
    expect(plan.alreadyRemapped).toBe(2);
    expect(store.subs).toEqual(['user_a', 'user_b']);
  });

  it('round-trips through the reversed mapping', async () => {
    const store = createStore(['1', '2']);

    await remapSubs(store, mappings, { apply: true, allowUnmapped: false });
    await remapSubs(store, reverseSubMappings(mappings), { apply: true, allowUnmapped: false });

    expect(store.subs).toEqual(['1', '2']);
  });

  it('refuses to apply with unmapped users unless allowed', async () => {
    const store = createStore(['1', '2', '9']);

    await expect(remapSubs(store, mappings, { apply: true, allowUnmapped: false })).rejects.toThrow('1 users');
    expect(store.subs).toEqual(['1', '2', '9']);

    await remapSubs(store, mappings, { apply: true, allowUnmapped: true });
    expect(store.subs).toEqual(['user_a', 'user_b', '9']);
  });

  it('refuses to apply on conflicts even when unmapped users are allowed', async () => {
    const store = createStore(['1', 'user_a', '2']);

    await expect(remapSubs(store, mappings, { apply: true, allowUnmapped: true })).rejects.toThrow('both subs');
    expect(store.subs).toEqual(['1', 'user_a', '2']);
  });
});
