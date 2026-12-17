# Billing

What billing does, and why, is in the
[Billing specification](https://outline.immich.cloud/doc/billing-specification-IKvfTYLhA4) on
FUTO Outline. This file covers the API settings it needs.

## Configuration

- `STRIPE_SECRET_KEY`: leave it unset to run without billing.
- `STRIPE_WEBHOOK_SECRET`: the `whsec_` signing secret of the Stripe webhook. Required with
  `STRIPE_SECRET_KEY`.
- `STRIPE_PRICE_ID`: the `price_` id of the metered storage price. Required with
  `STRIPE_SECRET_KEY`.
- `BILLING_RETURN_URL`: the web app's billing page, where Stripe sends users back after checkout
  and the customer portal. Required with `STRIPE_SECRET_KEY`.
- `STRIPE_PUBLISHABLE_KEY`: the `pk_` key the card form loads Stripe with. Required when
  `BILLING_SELF_MANAGED_COUNTRIES` is not empty.
- `BILLING_STARTS_AT`: the date billing starts, as a UTC date such as `2027-02-01`. Setting it,
  even to a future date, turns on the subscription requirement straight away. Leave it unset to
  require no subscription.
- `BILLING_SELF_MANAGED_COUNTRIES`: the self-payment countries. `US` by default. An unknown code
  stops the API from starting.
- `BILLING_REFUSED_COUNTRIES`: the countries checkout refuses. `AC,CN,CU,IR,KP,RU,SY,TA,XK` by
  default. An unknown code stops the API from starting.
- `BILLING_MINIMUM_MEGABYTE_MONTHS`: the least usage a period is charged for. `125952` by default.
- `BILLING_MINIMUM_MEGABYTE_MONTHS_CHARGE`: what that least usage costs, in cents; usage above it costs
  the price. Unset charges it at the price. Stripe's price is per unit, so the API reports the usage
  whose cost at the price is the bill: with `500000`, `300` and $6.50 per TB-month, 1 TB of usage
  reports 0.961538 TB-months.
- `BILLING_MINIMUM_CHARGE`: the amount owed, in cents, below which charging waits. `4200` by default.

Stripe account settings are in
[Appendix: Stripe account configuration](https://outline.immich.cloud/doc/appendix-stripe-account-configuration-eybwt7r3ed)
in the specification.

## Free storage (entitlements)

Staff grant free storage from admin-web, on a user's page or, for a whole email domain, on the
Free storage page. A grant (`billingEntitlements`) targets one user or a domain and lasts forever
or until `endsAt`; revoking it ends it at once. A domain grant is a live rule that also covers
users who sign up later.

- It covers the payer, so an owner's grant makes the whole family's storage free. A member's own
  grant only counts once they pay for themselves.
- While it is in force, backups need no subscription.
- Days it covers are recorded with `entitled` set and no usage, so a subscriber pays nothing for
  them. A period in which every day is covered is not charged the minimum.
