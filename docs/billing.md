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
- `BILLING_STARTS_AT`: the date billing starts, as a UTC date such as `2027-02-01`. From that date,
  users with the `billing` flag need a subscription to back up and restore; before it, their storage
  is free and the billing emails count down to it. Leave it unset to require no subscription.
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
- `BILLING_MAX_CARRIED_PERIODS`: the most billing periods a balance below `BILLING_MINIMUM_CHARGE`
  is carried forward; the next period charges it whatever its amount. `2` by default, so a balance
  is charged in the third period it has accrued in. Periods without usage still count once a
  balance is carried.

Stripe account settings are in
[Appendix: Stripe account configuration](https://outline.immich.cloud/doc/appendix-stripe-account-configuration-eybwt7r3ed)
in the specification.

## Free storage (entitlements)

After someone signs up, find their account in **Admin → Users**. Under **Free storage**,
choose **Grant free storage**, enter a whole number of GB, and add a staff-only reason. Leave
**Never expires** on or set an end date (midnight UTC). Select **Unlimited storage** for no
storage limit. The grant follows the account if the email changes. No Discord connection is needed.

For an individual grant, **Generic** (the form default) confirms the allowance without stating a
reason. Choose **Thank you** to express appreciation or **No email** to grant silently. The preview
shows the recipient, billing terms and expiry. The staff reason stays private. Domain grants are
always silent. A skipped or failed email leaves the grant in place. Do not create a second grant
to retry delivery.

| Billing choice | Subscription needed | What the payer owes |
|---|---|---|
| No subscription required (default) | No | Backups and restores within the allowance need no card or checkout. Subscribers also get the allowance. |
| Free with a subscription | Yes | No storage charge for a period fully covered by the allowance. The usual plan minimum applies to excess usage. |
| Subscription at the base price | Yes | The base price still applies. The grant adds storage to the amount included in the plan. Unlimited storage still costs the base price. |

For example, on a plan with 500 GB for $3 per month, a 250 GB grant at the base price gives the
payer 750 GB for $3. Normal usage charges apply beyond that. The price and included storage use
the billing configuration above. The standard timing for reporting and collecting payments is unchanged.

Both subscriber options require an active subscription when billing is enforced. Scheduled cancellation
keeps the benefit until the subscription ends. A payment failure that makes the subscription inactive
stops the benefit. Daily usage applies the subscription status at noon UTC, including when
meter readings arrive late. When checkout spans noon, the first confirmed status applies from
the first billed day. An account with a separate grant for 50 GB without subscribing keeps that 50 GB.

The admin API accepts `POST /api/user/{id}/billing/entitlements` with a body such as
`{"freeGigabytes": 100, "endsAt": null, "reason": "Discord support"}`. Omit `freeGigabytes` for
unlimited storage. Both flags default to false. Set `requiresSubscription` for free storage with a
subscription. Set both `requiresSubscription` and `keepMinimum` for extra storage at the base price.
The API rejects `keepMinimum` without `requiresSubscription`. The same three choices are available
on `POST /api/billing/entitlements/domains`, where storage is unlimited. Existing grants keep their
original terms. Domain rules also cover future signups.

On individual grants, send `emailTemplate` as `generic` or `thank_you` to request a notification.
The response reports `emailStatus` as `queued` when the provider accepts it, `skipped` when email
or the account is disabled or the address has bounced or complained, or `failed` when delivery
could not be confirmed within five seconds. Omit `emailTemplate` to send nothing and receive no `emailStatus`.

- Grants never add together. The largest eligible allowance sets the storage discount. A smaller
  grant that waives the base price still waives it within its own limit. If two allowances have
  the same size, the waiver wins. Revoking a grant immediately removes its access benefit.
- The payer's allowance covers the whole family once. A member's own grant applies when they
  pay for themselves.
- 1 GB is 1,000,000,000 billable bytes after the normal per-connection object-size rules.
  Without a subscription, usage up to and including the unconditional allowance is covered.
  Above it, new repositories and new backup and restore URLs require a subscription. This
  uses the latest connection metrics, so an in-progress upload can exceed the allowance.
  Going over does not start a subscription or charge an unsubscribed account.
- Each UTC day uses eligible grants in force during any part of that day. The worker keeps
  the full daily peak and subtracts the largest allowance before converting excess bytes to
  MB-months. A day covered by a waiver has `entitled` set. The plan minimum is waived only
  when every day in that period qualifies. A bonus at the base price alone leaves `entitled`
  unset even on days with zero usage. Earlier balances still carry forward.

Deploy both database migrations, the API and the worker before using the new admin controls.
Older versions can interpret restricted grants as unconditional or unlimited. Rollback stops if any grant
depends on a setting that would be lost, including expired or revoked grants. Preserve the
grant history and resolve those rows before attempting a downgrade.

### Discord storage offers

In **Admin → Free storage → Discord offers**, create a named offer with a whole number of GB,
a billing option from the table above and one or more Discord role IDs or individual user IDs.
Anyone matching **any** listed role or user ID can claim. The bot ignores the server’s
`@everyone` role. The name is for staff. Choose a thank-you or generic email, or no email.
An optional end date applies to both claims and the storage itself.

Creating an offer does not publish it. A Discord staff member runs `/storage-offer` in the
intended text channel and pastes the offer ID into the `offer` field. Everyone who can read
the channel can see **Check eligibility**. The button reveals no allowance or recipients.
Eligible members sign in or sign up and link Discord if needed, then confirm the current terms
and masked account privately. The bot checks current roles again on confirmation. If the
offer changed after the preview, the member must review and confirm the new version.
The grant, claim and optional email request are saved together. The worker checks for
pending confirmations every 30 seconds and sends up to 50 at a time,
one after another. Failed sends retry after 1, 5, 15 and 60 minutes using the same email
idempotency key. The worker skips revoked or expired grants and deleted recipients.

Each offer can be claimed once per Discord account and once per Backups account. Switching
links or revoking a grant does not reset the claim. After account deletion, the Discord ID
and claim date remain to prevent a second claim. The account link, email and storage usage
are no longer shown. Losing a role after claiming does not remove storage. Closing the offer
stops new claims, including through old buttons, and leaves existing grants in place. To
withdraw one allowance, open the offer and revoke that claim.
The claims list shows current stored GB and includes the family’s storage for an owner.

The Free storage overview lists each offer once, including offers with no claims. Select the
claim count to search accounts, see the actual terms for each grant or review the change history.
The Direct grants and Domains tabs exclude claims. Individual account pages still include them.

Use **Edit** on an open offer to change its name, storage, subscription terms, expiry,
eligible roles or people, and confirmation email. By default changes apply to new claims.
For an increase or extension with unchanged subscription terms, staff can also upgrade
eligible existing grants. Review shows the change and number affected. The server checks
the offer version, claim count and upgrade count again when saving. A grant is skipped if it
was revoked, removed or expired, has different subscription terms, would lose storage or
time, or already has the new terms. The edit keeps the claim ID. For each upgrade, the
original grant ends as its replacement starts. Both grants keep their own terms and use
the existing daily billing rules. Earlier UTC days keep their original allowances even when metering arrives late. An upgrade does
not queue another claim email. Pending emails keep their original template and retry key.

Deploy the migration, API, worker and bot before enabling the editor. Existing confirmation
buttons without a version refer to the first version. Older public messages may still list
specific terms. Update or replace those messages when changing the offer.

## One-time storage credits

On a user’s **Free storage** section, choose **Issue credits** to top up an account. Enter a whole
number of GB-months, a private reason, an optional UTC expiry and a generic, thank-you or silent
notification. The admin API accepts `POST /api/user/{id}/billing/credits` with a unique
`requestId` (UUID), `gigabyteMonths`, `endsAt` (or null), `reason` and optional `emailTemplate`.
Reuse the same request ID if the response is lost. A retry cannot add credits or send a second email.
Withdrawing a top-up removes its unused balance. It does not reverse spending.

Discord offers can grant one-time credits. The deadline to **claim** an offer and the expiry of
**unused credits** are independent. Either can be left open. Closing the offer, editing its amount
or removing a role never changes an existing credit balance. To give a previous claimant more,
apply a direct top-up. Claims use the same Discord eligibility, account confirmation, one-claim
limits and queued emails as recurring grants.

### How credits are applied

- 1 TB-month is 1,000 GB-months or 1,000,000 MB-months. The ledger stores whole MB-months.
  Spending depends on storage and time, independent of any future purchase price.
- The family owner's balance pays for the whole family. A member's own credits stay on hold and
  can still expire. Apply recurring allowances before spending credits. An empty credit-only
  account or storage fully covered by a recurring waiver consumes nothing.
- Without a subscription, the first day with chargeable storage starts a UTC month. Reserve
  500 GB-months immediately, once per payer and period, even for a single day of use. Use
  calendar anniversaries, retaining the original day across short months. Divide cumulative
  daily peak bytes by the days in that period and round once to MB-months. Spend additional
  credits only above the reserve. For example, 1 TB-month covers two full months at 100 GB,
  one month at 1 TB or about half a month at 2 TB.
- Spend the earliest expiry first, then non-expiring grants. Expiry applies to the unspent
  balance. The part of the reserve already paid for remains usable until the end of its period.
  A balance below 500 GB-months cannot start a new credit-only period. It remains available
  for a later top-up or subscription.
- Access checks estimate unmetered usage from current storage. Only completed daily readings
  debit the balance. Access to new backups and restores pauses when the balance cannot cover
  usage. An overrun never creates a negative balance or starts a subscription. The worker sends
  expiry and renewal warnings in the last seven days and a notice when coverage runs out.
- Subscribers keep the provider's existing daily MB-month conversion, rounding, billing period
  and configured plan minimum. Credits cover the base first, even on an empty paid subscription. With a 500 GB / $3 plan, 250 GB-months of credit leave $1.50 of the base, and
  500 GB-months cover it. Extra usage is charged at the normal rate after credits run out.
  A top-up can reduce the open period. It cannot rewrite a closed invoice or pay old debt.
  The existing payment-failure rules still apply.

### Operations

Run the migration before deploying the API, worker, bot and admin UI. Upgrade clients to see
balances, expiry and credit history. The worker waits for complete meter readings and records
each daily balance and its debits in one transaction. Recorded subscription usage keeps its
credit adjustment after account deletion. A migration rollback refuses to discard live balances,
credit offers or funded usage.

The worker publishes `billing_storage_credit_megabyte_months` every five minutes. Each offer ID
and the shared `direct` source report `issued`, `spent` and `available` across existing accounts.
The difference is expired or withdrawn credit. These are balances, so deleting an account removes
its amounts from future samples. Use the offer info gauge to resolve names.

Only direct staff grants and Discord offers issue credits today. A separate purchase source and
unique reference are reserved for a future payment integration. No checkout, price or automatic
recharge is enabled. Before accepting money, add verified payment fulfilment, refund and dispute
handling, receipt history and reconciliation.

## Effective monthly price per TB

Divide `billing_expected_monthly_revenue` by `billing_paying_storage_bytes` in decimal TB for the
same currency and worker. This estimates pre-tax revenue per TB at current usage. Each active payer
with a positive projected charge contributes their full monthly charge, including the base price,
and all of their family's actual stored bytes, including storage covered by the plan or a grant.
Fully waived accounts contribute neither. A paying account with no data still contributes its
base charge. With no stored bytes across paying accounts the rate is undefined.

## Emails

The yucca-api worker checks every 10 minutes for billing emails to send. `billingNotices` records each
one, so a user never gets the same email twice. Nothing is sent without Stripe or Resend.

| Email | Sent to | When |
|---|---|---|
| Billing is on | Users with the `billing` flag who pay for themselves (not covered by a family owner) and have no active subscription | Once, after `BILLING_STARTS_AT` is set. Shows the start date and, for users with backups, their usage and estimated monthly cost |
| Reminder | The same users, if they have stored data | 14, 7, 3 and 1 days before `BILLING_STARTS_AT`. Only the most urgent reminder whose window opened after the first email is sent, and moving the start date starts the countdown again |
| Allowance exceeded | Payers without an active subscription | Once per allowance size and end date when billing is enforced and billable storage exceeds the free allowance. Explains how to resume backups. |
| Payment failed | The subscription owner | When a payment fails, with the date backups pause (`BILLING_GRACE_PERIOD_DAYS` later). Shows the amount due, the card and Stripe's decline reason from the open invoice; when the bank asks for authentication, the button opens Stripe's hosted invoice page |
| Backups paused | The subscription owner | When the grace period ends and the subscription becomes inactive, with the same payment details |
| Cancelled | The subscription owner | When a cancellation is scheduled, with the backups and billable data it covers |
| Subscription ended | The subscription owner | When a subscription that was once active ends as cancelled |

Every email that mentions retention says the data is kept until at least `BILLING_RETENTION_DAYS` (30)
days after backups stop, may be deleted any time after that, and is deleted by `BILLING_DELETION_DAYS` (90)
days after at the latest, with both dates spelled out.

These emails are skipped while a grant covers all current storage without a subscription. Disabled accounts and addresses that bounced or complained are skipped; a skipped email is tried again
on the next run. Backups-paused and subscription-ended emails are not sent for events more than 7 days old.

### Free storage metrics

Every five minutes the metrics worker records `billing_free_storage_covered_bytes` (current
billable bytes covered by grants), `_granted_bytes` (finite allowances), `_stored_bytes`
(actual stored bytes, including excess), `_payers` and `_claims` under the same prefix.
`source` separates offers, direct grants and email domains. Join the stable `offer_id` to
`billing_free_storage_info == 1` for the current staff-facing name. Avoid personal information
in offer names. No account IDs, addresses, Discord IDs or staff reasons are exported.

All claims count, even after a revocation or deletion. Usage includes only eligible payers
and sums family storage once. A waiver covering the entire payer takes precedence, then
the largest grant wins. Ties prefer a waiver, later expiry, earlier creation and finally
the grant ID. A base-price bonus covers only bytes beyond the included plan storage.
Closing an offer preserves existing grants. These gauges show current usage, independent
of monthly peak calculations and payment collection.
