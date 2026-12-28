const urls = {
  billingUrl: 'https://backups.futo.cloud/dashboard/billing',
  backupsUrl: 'https://backups.futo.cloud/dashboard/backups',
};
const notification = {
  dashboardUrl: 'https://backups.futo.cloud/dashboard/backups',
  settingsUrl: 'https://backups.futo.cloud/dashboard/notifications',
};
const retention = { keptUntil: '31 January 2027', deletedBy: '1 April 2027' };
const usage = { storedData: '1.23 TB', backups: 3, monthlyCost: '$12.30' };

export const samples = {
  invite: ['renderInviteEmail', { inviteCode: 'ABCDE12345', inviteUrl: 'https://backups.futo.cloud/login/invite' }],
  'family-invite': [
    'renderFamilyInviteEmail',
    { ownerName: `O'Brien & <b>"Söns"</b>`, inviteUrl: 'https://backups.futo.cloud/family/join?token=a&b=<c>"' },
  ],
  'testing-group-added': [
    'renderTestingGroupAddedEmail',
    { groupName: 'Early birds', dashboardUrl: 'https://backups.futo.cloud/dashboard' },
  ],
  'backup-status': [
    'renderBackupStatusEmail',
    {
      outcome: 'failure',
      recovered: false,
      repositoryName: 'photos',
      connectionName: 'My Immich',
      finishedAt: '3 Jan 2027, 04:05 UTC',
      duration: '1 hr, 2 min, 3 sec',
      ...notification,
    },
  ],
  'backup-overdue': [
    'renderBackupOverdueEmail',
    {
      connectionName: 'My NAS',
      repositories: [
        { name: 'photos', lastSuccessfulBackup: '1 Jan 2027, 00:00 UTC', cause: { kind: 'failing', failures: 2 } },
        { name: 'videos', lastSuccessfulBackup: null, cause: { kind: 'silent', lastSeen: null } },
      ],
      ...notification,
    },
  ],
  'storage-grant': [
    'renderStorageGrantEmail',
    {
      subject: 'Your FUTO Backups storage allowance',
      intro: 'We’ve added a storage allowance to your FUTO Backups account.',
      allowance: '500 GB of free storage',
      terms: 'You can back up and restore without a subscription or payment card.',
      expires: 'This allowance does not expire.',
      familyNotice: 'Your family owner manages storage.',
      note: 'If you manage a family, everyone shares your allowance.',
      action: { href: 'https://backups.futo.cloud/dashboard', label: 'View dashboard' },
    },
  ],
  'billing-enabled': [
    'renderBillingEnabledEmail',
    { exceededGigabytes: 1500, startsAt: '1 January 2027', started: true, usage, retention, ...urls },
  ],
  'billing-reminder': [
    'renderBillingReminderEmail',
    { daysLeft: 1, startsAt: '1 January 2027', usage, retention, ...urls },
  ],
  'billing-payment': [
    'renderBillingPaymentEmail',
    {
      stage: 'failed',
      pausesOn: '10 January 2027',
      payment: {
        amountDue: '$1,234.50',
        card: 'Visa ending in 4242',
        reason: 'Your card was declined.',
        paymentUrl: 'https://invoice.stripe.com/i/acct_1/live_x?s=ap&y=1',
        needsAuthentication: false,
      },
      retention,
      billingUrl: urls.billingUrl,
    },
  ],
  'billing-cancelled': [
    'renderBillingCancelledEmail',
    {
      stage: 'scheduled',
      endsAt: '31 January 2027',
      accessEndsAt: '1 March 2027',
      stopped: false,
      backups: 2,
      billableData: '1.5 GB',
      retention,
      billingUrl: urls.billingUrl,
    },
  ],
};
