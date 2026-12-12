# Families

A **family** is a billing account with more than one member: the owner pays for the storage of
everyone in it. Billing and family membership live in yucca-api's Postgres, not the identity
provider, so Clerk (or whichever IdP comes next) only ever answers "who is this".

## Model

| Table | Role |
|---|---|
| `billingAccounts` | The billing unit. `ownerId` is unique: a user owns at most one. |
| `billingAccountMembers` | `userId` is the primary key: every user is in exactly one billing account, the owner included. |
| `billingAccountInvites` | Pending, accepted or revoked invites. Only `sha256(token)` is stored; invites expire after 14 days. |

Every user gets a billing account of their own: the migration backfills one per existing user, and
registration and every web sign-in create it if it is missing (`getOrCreateMembership`), so there
is no separate solo code path. A family is just a billing account whose member count is above one.

Deleting the owner cascades their billing account away; the remaining members get a fresh account
of their own the next time they sign in or open the family page.

## Rules

- Only the owner invites, revokes invites and removes members. Inviting needs the `families`
  feature flag; accepting, leaving and removing don't, so a member never gets stuck.
- Joining moves the member into the family and deletes their now-empty solo account. It is refused
  when the user already belongs to another family, or owns one that has other members.
- Leaving (member) or being removed (owner) gives the member a new billing account of their own.
  Their account, connections and repositories never move: only who pays changes.
- The owner sees every member's billed bytes and the family total; members see their own usage only.
  Nobody sees anyone else's repositories.
- There is no member cap; storage is usage-billed, so extra members only add bytes the owner pays for.

## Invite flow

`POST /family/invites` creates the invite, emails `${web origin}/family/join?token=…` (the web
origin is taken from `OIDC_REDIRECT_URI`) and always returns the link, so the owner can share it
when email delivery is off. `GET /family/join?token=` is public and previews the inviter.

- **Signed in**: the join page posts `POST /family/join`.
- **Signed out**: the join page signs in through `GET /auth/oidc/login?family_invite=…&redirect=…`.
  A *new* user registering with a pending invite is created straight into the family, then lands on
  `/dashboard/family`. The invite row is locked and consumed inside the registration transaction, so
  one invite admits one account; a stale invite still registers the user, outside the family. An *existing* user
  is only signed in and returns to the join page to accept explicitly.

## Where things live

| Concern | Location |
|---|---|
| Schema | `packages/yucca-api/src/schema/tables/billingAccount*.table.ts` |
| User API (`/family`) | `packages/yucca-api/src/{controllers,services}/family.*` |
| Signup through an invite | `AuthService.registerUser` (`packages/yucca-api/src/services/api/auth.service.ts`) |
| Invite email | `packages/emails/src/emails/family-invite.svelte` |
| Web | `packages/web/src/routes/dashboard/family/`, `packages/web/src/routes/family/join/` |
| Admin (read-only) | `GET /user/:id/family` in the yucca-api admin entrypoint, Family card in admin-web |
