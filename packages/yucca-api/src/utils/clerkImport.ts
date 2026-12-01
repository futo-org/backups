import { SubMapping } from 'src/utils/subRemap.js';
import { z } from 'zod';

export type ZitadelUser = {
  id: string;
  orgId: string;
  state: string;
  email?: string;
  emailVerified: boolean;
  firstName?: string;
  lastName?: string;
  passwordHash?: string;
  otpSecret?: string;
  idpLinks: number;
};

export type PasswordHasher = 'bcrypt' | 'argon2id' | 'argon2i';

export type ClerkUserInput = {
  external_id: string;
  email_address: string[];
  email_address_identification_status: ('verified' | 'reserved')[];
  first_name?: string;
  last_name?: string;
  password_digest?: string;
  password_hasher?: PasswordHasher;
  skip_password_checks?: boolean;
  skip_password_requirement?: boolean;
  skip_legal_checks: boolean;
  totp_secret?: string;
};

export type ClerkPasswordInput = Required<
  Pick<ClerkUserInput, 'password_digest' | 'password_hasher' | 'skip_password_checks'>
>;

export type ClerkUserRef = { id: string; externalId: string | null };

export type ClerkImportPlan = {
  create: (ZitadelUser & { email: string })[];
  syncPassword: { clerkId: string; user: ZitadelUser }[];
  existing: SubMapping[];
  skippedStates: { id: string; state: string }[];
  skippedWithoutEmail: string[];
  hashFormats: Record<string, number>;
  unsupportedHashes: string[];
  withoutPassword: number;
  withOtp: number;
  unverifiedEmails: number;
  idpLinked: number;
};

export type ClerkImportResult = {
  mappings: SubMapping[];
  created: number;
  passwordsSynced: number;
  failures: { id: string; error: string }[];
};

export type ClerkUserStore = {
  createUser(input: ClerkUserInput): Promise<{ id: string }>;
  updatePassword(clerkId: string, input: ClerkPasswordInput): Promise<void>;
};

const IMPORTABLE_STATES = new Set(['USER_STATE_ACTIVE', 'USER_STATE_INITIAL']);

const INVISIBLE_CHARACTERS = /[\u200B-\u200D\u2060\uFEFF]/g;

const optionalText = z
  .string()
  .optional()
  .transform((value) => value?.trim() || undefined);

const optionalName = optionalText.transform((value) =>
  value?.replaceAll(INVISIBLE_CHARACTERS, '').trim() ? value : undefined,
);

const humanUserSchema = z.object({
  userId: z.string().min(1),
  state: z.string().default('USER_STATE_UNSPECIFIED'),
  user: z.object({
    profile: z.object({ firstName: optionalName, lastName: optionalName }).optional(),
    email: z.object({ email: optionalText, isEmailVerified: z.boolean().default(false) }).optional(),
    hashedPassword: z.object({ value: optionalText }).optional(),
    otpCode: optionalText,
  }),
});

const exportSchema = z.object({
  orgs: z.array(
    z.object({
      orgId: z.string(),
      humanUsers: z.array(humanUserSchema).default([]),
      userLinks: z.array(z.object({ userId: z.string() })).default([]),
    }),
  ),
});

export const parseZitadelExport = (input: unknown, orgIds: string[] = []): ZitadelUser[] => {
  const { orgs } = exportSchema.parse(input);

  return orgs
    .filter(({ orgId }) => orgIds.length === 0 || orgIds.includes(orgId))
    .flatMap(({ orgId, humanUsers, userLinks }) =>
      humanUsers.map(({ userId, state, user }) => ({
        id: userId,
        orgId,
        state,
        email: user.email?.email,
        emailVerified: user.email?.isEmailVerified ?? false,
        firstName: user.profile?.firstName,
        lastName: user.profile?.lastName,
        passwordHash: user.hashedPassword?.value,
        otpSecret: user.otpCode,
        idpLinks: userLinks.filter((link) => link.userId === userId).length,
      })),
    );
};

export const getPasswordHasher = (hash: string): PasswordHasher | undefined => {
  if (/^\$2[aby]\$/.test(hash)) {
    return 'bcrypt';
  }

  if (hash.startsWith('$argon2id$')) {
    return 'argon2id';
  }

  if (hash.startsWith('$argon2i$')) {
    return 'argon2i';
  }
};

const getHashFormat = (hash: string) => /^\$[^$]+\$/.exec(hash)?.[0] ?? 'unknown';

const toPasswordInput = (user: ZitadelUser): ClerkPasswordInput | undefined => {
  const hasher = user.passwordHash ? getPasswordHasher(user.passwordHash) : undefined;
  if (!user.passwordHash || !hasher) {
    return;
  }

  return { password_digest: user.passwordHash, password_hasher: hasher, skip_password_checks: true };
};

export const toClerkUserInput = (user: ZitadelUser & { email: string }): ClerkUserInput => ({
  external_id: user.id,
  email_address: [user.email],
  email_address_identification_status: [user.emailVerified ? 'verified' : 'reserved'],
  first_name: user.firstName,
  last_name: user.lastName,
  ...(toPasswordInput(user) ?? { skip_password_requirement: true }),
  skip_legal_checks: true,
  totp_secret: user.otpSecret,
});

export const getPasswordHashes = (users: ZitadelUser[]) =>
  new Map(users.map(({ id, passwordHash }) => [id, passwordHash]));

export const planClerkImport = (
  users: ZitadelUser[],
  clerkUsers: ClerkUserRef[],
  { previousPasswordHashes }: { previousPasswordHashes?: Map<string, string | undefined> } = {},
): ClerkImportPlan => {
  const clerkIdByExternalId = new Map(
    clerkUsers.flatMap(({ id, externalId }) => (externalId ? [[externalId, id] as const] : [])),
  );
  const plan: ClerkImportPlan = {
    create: [],
    syncPassword: [],
    existing: [],
    skippedStates: [],
    skippedWithoutEmail: [],
    hashFormats: {},
    unsupportedHashes: [],
    withoutPassword: 0,
    withOtp: 0,
    unverifiedEmails: 0,
    idpLinked: 0,
  };

  for (const user of users) {
    if (!IMPORTABLE_STATES.has(user.state)) {
      plan.skippedStates.push({ id: user.id, state: user.state });
      continue;
    }

    const { email } = user;
    if (!email) {
      plan.skippedWithoutEmail.push(user.id);
      continue;
    }

    const hasSupportedPassword = toPasswordInput(user) !== undefined;
    if (user.passwordHash) {
      const format = getHashFormat(user.passwordHash);
      plan.hashFormats[format] = (plan.hashFormats[format] ?? 0) + 1;
      if (!hasSupportedPassword) {
        plan.unsupportedHashes.push(user.id);
      }
    }
    plan.withoutPassword += hasSupportedPassword ? 0 : 1;
    plan.withOtp += user.otpSecret ? 1 : 0;
    plan.unverifiedEmails += user.emailVerified ? 0 : 1;
    plan.idpLinked += user.idpLinks > 0 ? 1 : 0;

    const clerkId = clerkIdByExternalId.get(user.id);
    if (!clerkId) {
      plan.create.push({ ...user, email });
      continue;
    }

    plan.existing.push({ from: user.id, to: clerkId });
    const passwordChanged =
      !previousPasswordHashes?.has(user.id) || previousPasswordHashes.get(user.id) !== user.passwordHash;
    if (previousPasswordHashes && hasSupportedPassword && passwordChanged) {
      plan.syncPassword.push({ clerkId, user });
    }
  }

  return plan;
};

export const runClerkImport = async (store: ClerkUserStore, plan: ClerkImportPlan): Promise<ClerkImportResult> => {
  const result: ClerkImportResult = { mappings: [...plan.existing], created: 0, passwordsSynced: 0, failures: [] };

  for (const user of plan.create) {
    try {
      const { id } = await store.createUser(toClerkUserInput(user));
      result.mappings.push({ from: user.id, to: id });
      result.created++;
    } catch (error) {
      result.failures.push({ id: user.id, error: `${error}` });
    }
  }

  for (const { clerkId, user } of plan.syncPassword) {
    try {
      await store.updatePassword(clerkId, toPasswordInput(user)!);
      result.passwordsSynced++;
    } catch (error) {
      result.failures.push({ id: user.id, error: `${error}` });
    }
  }

  return result;
};
