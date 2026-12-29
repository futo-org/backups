import { USERS, idOf, insert } from './seeds.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const GIGABYTE = 1_000_000_000;

export const CLUSTERS = ['eu-main', 'eu-other'];
export const REPOSITORIES = [0, 1, 2, 3, 4].map((index) => idOf(4, index + 1));

const PEOPLE = [...USERS, ...[3, 4, 5].map((index) => person(index))];

function person(index) {
  return { id: idOf(1, index), sub: `sub ${index}`, name: `User ${index}`, email: `user${index}@example.test` };
}

const seedStorage = async (db, at) => {
  await insert(db, 'users', PEOPLE);
  await db
    .updateTable('users')
    .set({ deletionRequestedAt: at(-3 * DAY), disabled: true })
    .where('id', '=', PEOPLE[4].id)
    .execute();
  const connections = PEOPLE.map(({ id }, index) => ({
    ...{ id: idOf(2, index + 1), userId: id, type: index % 2 ? 'restic' : 'immich' },
    ...{ name: `Connection ${index}`, clientName: 'Client' },
  }));
  await insert(db, 'connections', connections);
  const repositories = REPOSITORIES.map((id, index) => ({
    ...{ id, userId: PEOPLE[index].id, connectionId: connections[index].id, name: `Repository ${index}`, worm: false },
    ...{ siteCode: 'eu', storageClusterCode: CLUSTERS[index % 2] },
  }));
  await insert(db, 'repositories', repositories);
  await insert(
    db,
    'repositoryMetrics',
    REPOSITORIES.map((id, index) => ({
      ...{ id, sizeBytes: 5, lastStarted: at(-5 * DAY), lastBackup: at(-5 * DAY), lastBackupDuration: 3 },
      ...{ lastBackupStatus: index % 2 ? 'failed' : 'complete', lastSuccessfulBackup: at(-(5 + index) * DAY) },
    })),
  );
  await insert(
    db,
    'repositoryMeterHistory',
    [1, 2, 3].flatMap((day) =>
      repositories.map(({ id, userId, connectionId, storageClusterCode }, index) => ({
        ...{ repositoryId: id, userId, connectionId, connectionType: connections[index].type, storageClusterCode },
        ...{ sizeBytes: (index + 1) * day * 100 * GIGABYTE, objectCount: 1000 * day, timestamp: at(-day * DAY) },
      })),
    ),
  );
  await insert(
    db,
    'repositorySchedules',
    REPOSITORIES.slice(0, 3).map((repositoryId, index) => ({
      ...{ repositoryId, schedules: [{ cron: '0 2 * * *', timezone: ['UTC', 'Europe/Paris'][index % 2] }] },
      ...{ paused: false, graceSeconds: 0, updatedAt: at(-9 * DAY) },
    })),
  );
};

const seedInvites = async (db, at) => {
  await insert(db, 'inviteCodes', [
    { code: 'OPEN', name: 'Open', maxUses: null },
    { code: 'FEW', name: 'Few', maxUses: 5 },
  ]);
  await insert(db, 'userAllowlist', [
    { email: PEOPLE[0].email, inviteCode: 'A', invited: true, inviteUsed: true, inviteUsedAt: at(-DAY) },
    { email: 'waiting@example.test', inviteCode: 'B', invited: true },
    { email: 'pending@example.test', inviteCode: 'C' },
  ]);
  const ticket = { oidcCodeVerifier: 'verifier', userId: PEOPLE[0].id, repositoryId: REPOSITORIES[0] };
  await insert(db, 'tickets', [
    { ...ticket, token: 'old', oidcState: 'old', action: 'repository.delete', expiresAt: at(-40 * DAY) },
    { ...ticket, token: 'new', oidcState: 'new', action: 'repository.delete', expiresAt: at(DAY) },
  ]);
};

const seedCampaigns = async (db, at) => {
  const audience = {
    ...{ allUsers: true, includeDisabled: false, userIds: [], emails: ['guest@example.test'], featureFlags: [] },
    ...{ connectionTypes: [], allowlistPending: false },
  };
  const campaign = { audience, createdBy: 'staff', recipientCount: 4, markdown: '# Hello {{name}}\n\nA *change*.' };
  await insert(db, 'emailCampaigns', [
    ...[
      { ...campaign, stage: 'scheduled', category: 'transactional', subject: 'Due', scheduledAt: at(-HOUR) },
      { ...campaign, stage: 'scheduled', category: 'marketing', subject: 'News', scheduledAt: at(-HOUR / 2) },
      { ...campaign, stage: 'scheduled', category: 'marketing', subject: 'Later', scheduledAt: at(2 * DAY) },
      { ...campaign, stage: 'draft', category: 'marketing', subject: 'Draft' },
    ].map((row, index) => ({ ...row, id: idOf(5, index + 1) })),
  ]);
  await insert(
    db,
    'emailCampaignRecipients',
    [1, 2, 3].flatMap((index) =>
      [...PEOPLE.slice(0, 3), { id: null, name: 'Guest', email: 'guest@example.test' }].map(
        ({ id, name, email }, position) => ({
          ...{ id: idOf(10 + index, position), campaignId: idOf(5, index), userId: id, name, email },
        }),
      ),
    ),
  );
  await insert(db, 'emailSuppressions', [{ email: PEOPLE[1].email, reason: 'unsubscribed', source: 'admin' }]);
};

const seedBilling = async (db, at) => {
  const customers = PEOPLE.slice(0, 3).map(({ id }, index) => ({
    ...{ id: idOf(6, index + 1), userId: id, provider: 'stripe', providerCustomerId: `cus_${index}` },
    ...{ confirmedIp: '192.0.2.1', confirmedIpAt: at(-(index + 1) * 20 * DAY) },
  }));
  await insert(db, 'billingCustomers', customers);
  const subscription = {
    ...{ provider: 'stripe', route: 'self_managed', providerPriceId: 'price_1', status: 'active', currency: 'usd' },
    ...{ startedAt: at(-20 * DAY), currentPeriodStart: at(-20 * DAY), currentPeriodEnd: at(10 * DAY), syncedAt: at(0) },
  };
  const subscriptions = [{}, { paymentFailedAt: at(-30 * DAY) }, { cancelAt: at(3 * DAY) }].map((change, index) => ({
    ...{ ...subscription, paymentFailedAt: null, cancelAt: null, ...change, id: idOf(7, index + 1) },
    ...{ billingCustomerId: customers[index].id, providerSubscriptionId: `sub_${index}` },
  }));
  await insert(db, 'billingSubscriptions', subscriptions);
  await insert(db, 'billingStatements', {
    ...{ billingSubscriptionId: subscriptions[0].id, provider: 'stripe', providerInvoiceId: 'in_1', status: 'open' },
    ...{ periodStart: at(-50 * DAY), periodEnd: at(-20 * DAY), megabyteMonths: 5, subtotal: 4200, tax: 100 },
    ...{ total: 4300, currency: 'usd', syncedAt: at(-DAY) },
  });
  await insert(db, 'storageOffers', {
    ...{ id: idOf(8, 1), name: 'Friends', roleIds: ['1'], discordUserIds: [], freeGigabytes: 500, createdBy: 'staff' },
    ...{ requiresSubscription: false, keepMinimum: false, emailTemplate: 'generic' },
  });
  await insert(db, 'billingEntitlements', {
    ...{ id: idOf(9, 1), userId: PEOPLE[3].id, freeGigabytes: 500, requiresSubscription: false, keepMinimum: false },
    ...{ reason: 'offer', createdBy: 'staff', createdAt: at(-DAY) },
  });
  await insert(db, 'storageOfferClaims', {
    ...{ entitlementId: idOf(9, 1), offerId: idOf(8, 1), userId: PEOPLE[3].id, discordUserId: '4' },
    ...{ claimedAt: at(-DAY), emailDueAt: at(-HOUR) },
  });
};

/** Something to do for every job of the worker, relative to the time at which it starts. */
export const seedWorker = (now) => async (db) => {
  const at = (offset) => new Date(now + offset);
  await seedStorage(db, at);
  await seedInvites(db, at);
  await seedCampaigns(db, at);
  await seedBilling(db, at);
};
