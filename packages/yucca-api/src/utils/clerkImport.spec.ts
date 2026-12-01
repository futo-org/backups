import {
  ClerkImportPlan,
  ClerkUserStore,
  getPasswordHasher,
  getPasswordHashes,
  parseZitadelExport,
  planClerkImport,
  runClerkImport,
  toClerkUserInput,
  ZitadelUser,
} from 'src/utils/clerkImport.js';

const BCRYPT = '$2a$14$abcdefghijklmnopqrstuuJ3vZ0bq3m8Jtq4pQe5t9mJxwQ0p1y2W';
const ARGON2ID = '$argon2id$v=19$m=65536,t=3,p=4$c2FsdHNhbHQ$aGFzaGhhc2hoYXNo';
const PBKDF2 = '$pbkdf2-sha256$29000$c2FsdA$aGFzaA';

const exportFixture = {
  orgs: [
    {
      orgId: 'customers',
      humanUsers: [
        {
          userId: '1',
          state: 'USER_STATE_ACTIVE',
          user: {
            userName: 'alice@example.com',
            profile: { firstName: 'Alice', lastName: ' Liddell ' },
            email: { email: 'alice@example.com', isEmailVerified: true },
            hashedPassword: { value: BCRYPT },
            otpCode: 'JBSWY3DPEHPK3PXP',
          },
        },
        {
          userId: '2',
          state: 'USER_STATE_INITIAL',
          user: { profile: { firstName: '\u200B', lastName: ' \uFEFF ' }, email: { email: 'bob@example.com' } },
        },
        { userId: '3', state: 'USER_STATE_INACTIVE', user: { email: { email: 'carol@example.com' } } },
        { userId: '4', state: 'USER_STATE_ACTIVE', user: { profile: { firstName: 'No Email' } } },
      ],
      userLinks: [{ userId: '2', idpName: 'Google' }],
    },
    {
      orgId: 'staff',
      humanUsers: [{ userId: '9', state: 'USER_STATE_ACTIVE', user: { email: { email: 'admin@example.com' } } }],
    },
  ],
};

const user = (overrides: Partial<ZitadelUser> & { id: string }): ZitadelUser & { email: string } => ({
  orgId: 'customers',
  state: 'USER_STATE_ACTIVE',
  email: `${overrides.id}@example.com`,
  emailVerified: true,
  idpLinks: 0,
  ...overrides,
});

describe('parseZitadelExport', () => {
  it('flattens human users and their IdP links', () => {
    expect(parseZitadelExport(exportFixture)).toEqual([
      {
        id: '1',
        orgId: 'customers',
        state: 'USER_STATE_ACTIVE',
        email: 'alice@example.com',
        emailVerified: true,
        firstName: 'Alice',
        lastName: 'Liddell',
        passwordHash: BCRYPT,
        otpSecret: 'JBSWY3DPEHPK3PXP',
        idpLinks: 0,
      },
      {
        id: '2',
        orgId: 'customers',
        state: 'USER_STATE_INITIAL',
        email: 'bob@example.com',
        emailVerified: false,
        firstName: undefined,
        lastName: undefined,
        passwordHash: undefined,
        otpSecret: undefined,
        idpLinks: 1,
      },
      expect.objectContaining({ id: '3', state: 'USER_STATE_INACTIVE' }),
      expect.objectContaining({ id: '4', email: undefined }),
      expect.objectContaining({ id: '9', orgId: 'staff' }),
    ]);
  });

  it('keeps joiners inside real names and leaves other fields untouched', () => {
    const [user] = parseZitadelExport({
      orgs: [
        {
          orgId: 'customers',
          humanUsers: [
            {
              userId: '1',
              user: {
                profile: { firstName: 'Ali\u200Creza', lastName: 'Rahimi' },
                email: { email: 'a\u200Cb@example.com' },
                otpCode: 'JBSW\u200CY3DP',
              },
            },
          ],
        },
      ],
    });

    expect(user).toMatchObject({
      firstName: 'Ali\u200Creza',
      email: 'a\u200Cb@example.com',
      otpSecret: 'JBSW\u200CY3DP',
    });
  });

  it('keeps only the requested orgs', () => {
    expect(parseZitadelExport(exportFixture, ['staff']).map(({ id }) => id)).toEqual(['9']);
  });

  it('rejects something that is not an export', () => {
    expect(() => parseZitadelExport({ users: [] })).toThrow();
  });
});

describe('getPasswordHasher', () => {
  it.each([
    [BCRYPT, 'bcrypt'],
    ['$2b$10$x', 'bcrypt'],
    ['$2y$10$x', 'bcrypt'],
    [ARGON2ID, 'argon2id'],
    ['$argon2i$v=19$m=1,t=1,p=1$a$b', 'argon2i'],
    [PBKDF2, undefined],
    ['$scrypt$ln=16,r=8,p=1$a$b', undefined],
    ['plain', undefined],
  ])('maps %s to %s', (hash, hasher) => {
    expect(getPasswordHasher(hash)).toBe(hasher);
  });
});

describe('toClerkUserInput', () => {
  it('carries the password hash and TOTP secret', () => {
    expect(
      toClerkUserInput(user({ id: '1', firstName: 'Alice', passwordHash: BCRYPT, otpSecret: 'JBSWY3DPEHPK3PXP' })),
    ).toEqual({
      external_id: '1',
      email_address: ['1@example.com'],
      email_address_identification_status: ['verified'],
      first_name: 'Alice',
      last_name: undefined,
      password_digest: BCRYPT,
      password_hasher: 'bcrypt',
      skip_password_checks: true,
      skip_legal_checks: true,
      totp_secret: 'JBSWY3DPEHPK3PXP',
    });
  });

  it('keeps an email that Zitadel never verified unverified in Clerk', () => {
    expect(toClerkUserInput(user({ id: '1', emailVerified: false }))).toMatchObject({
      email_address: ['1@example.com'],
      email_address_identification_status: ['reserved'],
    });
  });

  it('skips the password requirement when the hash is missing or unsupported', () => {
    for (const passwordHash of [undefined, PBKDF2]) {
      const input = toClerkUserInput(user({ id: '1', passwordHash }));
      expect(input).toMatchObject({ skip_password_requirement: true });
      expect(input).not.toHaveProperty('password_digest');
    }
  });
});

describe('planClerkImport', () => {
  const users = [
    user({ id: '1', passwordHash: BCRYPT, otpSecret: 'SECRET' }),
    user({ id: '2', passwordHash: PBKDF2, emailVerified: false, idpLinks: 1 }),
    user({ id: '3', passwordHash: ARGON2ID }),
    user({ id: '4', state: 'USER_STATE_INACTIVE' }),
    { ...user({ id: '5' }), email: undefined },
  ];

  it('splits users into create, existing and skipped', () => {
    const plan = planClerkImport(users, [
      { id: 'user_c', externalId: '3' },
      { id: 'user_x', externalId: null },
    ]);

    expect(plan.create.map(({ id }) => id)).toEqual(['1', '2']);
    expect(plan.existing).toEqual([{ from: '3', to: 'user_c' }]);
    expect(plan.syncPassword).toEqual([]);
    expect(plan.skippedStates).toEqual([{ id: '4', state: 'USER_STATE_INACTIVE' }]);
    expect(plan.skippedWithoutEmail).toEqual(['5']);
    expect(plan.hashFormats).toEqual({ $2a$: 1, '$pbkdf2-sha256$': 1, $argon2id$: 1 });
    expect(plan.unsupportedHashes).toEqual(['2']);
    expect(plan).toMatchObject({ withoutPassword: 1, withOtp: 1, unverifiedEmails: 1, idpLinked: 1 });
  });

  describe('with a previous export', () => {
    const clerkUsers = [
      { id: 'user_a', externalId: 'a' },
      { id: 'user_b', externalId: 'b' },
      { id: 'user_c', externalId: 'c' },
      { id: 'user_d', externalId: 'd' },
    ];
    const current = [
      user({ id: 'a', passwordHash: BCRYPT }),
      user({ id: 'b', passwordHash: ARGON2ID }),
      user({ id: 'c', passwordHash: BCRYPT }),
      user({ id: 'd', passwordHash: PBKDF2 }),
      user({ id: 'e', passwordHash: BCRYPT }),
    ];

    it('syncs only supported hashes that changed or were not in the previous export', () => {
      const previous = getPasswordHashes([
        user({ id: 'a', passwordHash: BCRYPT }),
        user({ id: 'b', passwordHash: BCRYPT }),
        user({ id: 'd', passwordHash: BCRYPT }),
      ]);

      const plan = planClerkImport(current, clerkUsers, { previousPasswordHashes: previous });

      expect(plan.syncPassword.map(({ clerkId }) => clerkId)).toEqual(['user_b', 'user_c']);
      expect(plan.create.map(({ id }) => id)).toEqual(['e']);
    });

    it('syncs nothing without a previous export', () => {
      expect(planClerkImport(current, clerkUsers).syncPassword).toEqual([]);
    });
  });
});

const createStore = () => {
  const calls: { created: string[]; updated: string[] } = { created: [], updated: [] };
  const store: ClerkUserStore = {
    createUser: (input) => {
      if (input.email_address[0] === 'taken@example.com') {
        return Promise.reject(new Error('email taken'));
      }
      calls.created.push(input.external_id);
      return Promise.resolve({ id: `user_${input.external_id}` });
    },
    updatePassword: (clerkId) => {
      calls.updated.push(clerkId);
      return Promise.resolve();
    },
  };
  return { store, calls };
};

describe('runClerkImport', () => {
  it('creates users, syncs passwords and returns the full mapping', async () => {
    const { store, calls } = createStore();
    const plan: ClerkImportPlan = {
      ...planClerkImport([], []),
      create: [user({ id: '1' }), user({ id: '2', email: 'taken@example.com' })],
      existing: [{ from: '3', to: 'user_c' }],
      syncPassword: [{ clerkId: 'user_c', user: user({ id: '3', passwordHash: BCRYPT }) }],
    };

    const result = await runClerkImport(store, plan);

    expect(calls).toEqual({ created: ['1'], updated: ['user_c'] });
    expect(result).toEqual({
      mappings: [
        { from: '3', to: 'user_c' },
        { from: '1', to: 'user_1' },
      ],
      created: 1,
      passwordsSynced: 1,
      failures: [{ id: '2', error: 'Error: email taken' }],
    });
  });
});
