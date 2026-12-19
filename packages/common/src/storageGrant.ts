export const storageGrantTemplates = ['generic', 'thank_you'] as const;

export type StorageGrantTemplate = (typeof storageGrantTemplates)[number];

type StorageGrant = {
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
      ? 'An active subscription is required. You pay nothing for storage if this allowance is in effect for the entire billing period and you stay within it. Earlier charges still apply.'
      : 'You can back up and restore within this allowance without a subscription or payment card.',
  };
};

export const storageGrantMessage = (template: StorageGrantTemplate, grant: StorageGrant, familyMember: boolean) => {
  const thankYou = template === 'thank_you';
  return {
    subject: thankYou ? 'Thank you for supporting FUTO Backups' : 'Your FUTO Backups storage allowance',
    intro: thankYou
      ? 'Thank you for helping make FUTO Backups better. We’ve added a storage allowance to your account to show our appreciation.'
      : 'We’ve added a storage allowance to your FUTO Backups account.',
    ...describeStorage(grant),
    expires: grant.endsAt
      ? `This allowance ends on ${expiry.format(grant.endsAt)} UTC.`
      : 'This allowance does not expire.',
    note: familyMember
      ? 'Your family’s storage is currently managed by the family owner. This allowance applies only when you manage your own billing.'
      : 'If you have more than one allowance, the largest one you qualify for applies.',
  };
};
