export const storageGrantTemplates = ['generic', 'thank_you'] as const;

export type StorageGrantTemplate = (typeof storageGrantTemplates)[number];

type StorageGrant = {
  isCredit?: boolean;
  freeGigabytes: number | null;
  requiresSubscription: boolean;
  keepMinimum: boolean;
  endsAt: Date | null;
};

const expiry = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' });

const describeStorage = ({ freeGigabytes, requiresSubscription, keepMinimum }: StorageGrant) => {
  const amount = freeGigabytes === null ? null : `${freeGigabytes.toLocaleString('en-GB')} GB`;
  if (keepMinimum) {
    return {
      allowance: amount ? `${amount} of extra storage` : 'Unlimited storage at the base price',
      terms: amount
        ? 'This is on top of the storage included in your plan. You need an active subscription and still pay the base price.'
        : 'An active subscription is required. You still pay the base price.',
    };
  }

  return {
    allowance: amount ? `${amount} of free storage` : 'Unlimited free storage',
    terms: requiresSubscription
      ? 'An active subscription is required. You pay nothing for storage if this allowance is in effect for the entire billing period and you stay within it. Earlier charges still apply.' +
        (amount ? ' If you go over, your plan’s usual charges apply.' : '')
      : 'You can back up and restore without a subscription or payment card.' +
        (amount ? ' Without a subscription, backups and restores stop if you exceed this allowance.' : ''),
  };
};

export const storageGrantMessage = (template: StorageGrantTemplate, grant: StorageGrant, familyMember: boolean) => {
  const thankYou = template === 'thank_you';
  if (grant.isCredit) {
    const amount = grant.freeGigabytes ?? 0;
    const display =
      amount % 1000 === 0
        ? `${(amount / 1000).toLocaleString('en-GB')} TB-months`
        : `${amount.toLocaleString('en-GB')} GB-months`;
    return {
      subject: thankYou ? 'Thank you for supporting FUTO Backups' : 'Your FUTO Backups storage credits',
      intro: thankYou
        ? 'Thank you for helping make FUTO Backups better. We’ve added storage credits to your account.'
        : 'We’ve added storage credits to your FUTO Backups account.',
      allowance: `${display} of one-time storage credits`,
      terms:
        'Every month with billable storage uses at least 500 GB-months. Storing more uses credits faster. Credits cover the base price first. Your subscription pays any remainder. Without one, backups and restores pause when coverage runs out.',
      expires: grant.endsAt
        ? `Unused credits expire on ${expiry.format(grant.endsAt)} UTC.`
        : 'These credits never expire.',
      familyNotice: familyMember
        ? 'Your family owner manages storage. You can use these credits when you manage your own billing.'
        : null,
      note:
        amount < 500
          ? 'Combine these credits with another top-up or a subscription to cover the monthly minimum.'
          : 'An account with enough credits can back up without a subscription or payment card. A family shares its owner’s credits.',
    };
  }

  return {
    subject: thankYou ? 'Thank you for supporting FUTO Backups' : 'Your FUTO Backups storage allowance',
    intro: thankYou
      ? 'Thank you for helping make FUTO Backups better. We’ve added a storage allowance to your account to show our appreciation.'
      : 'We’ve added a storage allowance to your FUTO Backups account.',
    ...describeStorage(grant),
    expires: grant.endsAt
      ? `This allowance ends on ${expiry.format(grant.endsAt)} UTC.`
      : 'This allowance does not expire.',
    familyNotice: familyMember
      ? 'Your family owner manages storage. This allowance applies only when you manage your own billing.'
      : null,
    note: 'If you manage a family, everyone shares your allowance. If you have multiple allowances, the largest one you qualify for applies.',
  };
};

type StorageTerms = {
  freeGigabytes: number | null;
  requiresSubscription: boolean | null;
  keepMinimum: boolean | null;
  endsAt: Date | string | null;
};

export function isStorageUpgrade(current: StorageTerms, next: StorageTerms) {
  if (
    current.freeGigabytes === null ||
    next.freeGigabytes === null ||
    current.requiresSubscription !== next.requiresSubscription ||
    current.keepMinimum !== next.keepMinimum
  ) {
    return false;
  }
  const end = (value: StorageTerms) => (value.endsAt ? new Date(value.endsAt).getTime() : Infinity);
  return (
    next.freeGigabytes >= current.freeGigabytes &&
    end(next) >= end(current) &&
    (next.freeGigabytes > current.freeGigabytes || end(next) > end(current))
  );
}
