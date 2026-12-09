# Billing

What billing does, and why, is in the
[Billing specification](https://outline.immich.cloud/doc/billing-specification-IKvfTYLhA4) on
FUTO Outline. This file covers the API settings it needs.

## Configuration

- `STRIPE_SECRET_KEY`: leave it unset to run without billing.
- `BILLING_STARTS_AT`: the date billing starts, as a UTC date such as `2027-02-01`.
- `BILLING_SELF_MANAGED_COUNTRIES`: the self-payment countries. Empty by default. An unknown code
  stops the API from starting.

Stripe account settings are in
[Appendix: Stripe account configuration](https://outline.immich.cloud/doc/appendix-stripe-account-configuration-eybwt7r3ed)
in the specification.
