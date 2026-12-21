import { createHash } from 'node:crypto';
import { MB_PER_TB } from 'src/constants.js';
import { env } from 'src/env.js';
import type { ProviderCurrentPrice } from 'src/repositories/billingProvider.repository.js';
import { estimateMonthlyCost } from 'src/utils/billing.js';
import { formatEmailMoney } from 'src/utils/email.js';
import { formatUtcDay } from 'src/utils/usageMath.js';

export const paymentAuthorization = ({ currency, perTerabyteMonth }: ProviderCurrentPrice) => {
  const money = (amount: number) => formatEmailMoney(amount, currency);
  const minimum = env.BILLING_MINIMUM_MEGABYTE_MONTHS;
  const threshold = env.BILLING_MINIMUM_CHARGE;
  const periods = env.BILLING_MAX_CARRIED_PERIODS;
  const rate = money(Number(perTerabyteMonth));
  const disclosure = [
    'Your subscription renews monthly. Stripe Managed Payments collects payment through Link.',
    env.BILLING_STARTS_AT && env.BILLING_STARTS_AT > new Date()
      ? `Storage charges start on ${formatUtcDay(env.BILLING_STARTS_AT)} (UTC).`
      : '',
    `We bill in arrears for daily storage use, including family storage you cover. Prices are in ${currency.toUpperCase()} before applicable tax.`,
    minimum > 0
      ? `The monthly minimum of ${money(estimateMonthlyCost(0, perTerabyteMonth))} covers ${minimum / MB_PER_TB} TB-months. Additional usage costs ${rate} per TB-month.`
      : `Storage costs ${rate} per TB-month.`,
    'Free allowances apply where eligible.',
    threshold && periods
      ? `We carry balances below ${money(threshold)} forward for up to ${periods} more billing ${periods === 1 ? 'period' : 'periods'}.`
      : '',
    'Cancel in Billing at any time. Cancellation takes effect at period end, when any outstanding usage is due. You can withdraw permission for future direct charges in Billing without cancelling your subscription.',
  ]
    .filter(Boolean)
    .join(' ');
  const termsVersion = env.BILLING_PAYMENT_TERMS_VERSION;
  const authorizationText =
    'I authorize FUTO Holdings, Inc. to have Stripe save the payment method I choose at checkout and, after advance notice by email, to charge it automatically for this FUTO Backups subscription if FUTO takes over billing from Stripe Managed Payments. This covers only the storage charges described above and any applicable tax.';
  const authorizationVersion = createHash('sha256')
    .update(JSON.stringify([termsVersion, disclosure, authorizationText, env.STRIPE_PRICE_ID, perTerabyteMonth]))
    .digest('hex');

  return { authorizationVersion, termsVersion, disclosure, authorizationText };
};
