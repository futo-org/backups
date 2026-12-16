# Feature flags

Per-user product gating for yucca. The system is built so it lasts: **the set
of flags is code, the state of flags is data.**

## Model

- **Registry (code)** — `packages/common/src/features.ts`, exported from
  `@common/server` as `FeatureFlags`. Each entry has a `key`, a boolean
  `default`, a `stage`, a `description`, and the `since` version. This is the
  single source of truth for what flags exist and what they default to.
- **Overrides (data)** — the `userFeatureFlagOverride` table (one row per
  deliberate per-user decision): `(userId, flag)` unique, a boolean `value`,
  plus `setBy` (the admin `sub`) and `reason` for the audit trail.
- **Testing groups (data)** — `testingGroups`, `testingGroupMembers` and
  `testingGroupInviteLinks`. A group is scoped to a `stage`, a list of `flags`,
  or both, and only ever turns flags **on**. A stage scope grants every
  registered flag at that stage or a riper one (`experimental` also gets `beta`
  and `ga`; `retired` is never granted by stage), resolved at request time, so
  flags added or promoted later follow automatically.
- **Resolution** — everywhere, a user's effective flags are
  `resolveFeatures(overrides, testingGroups)`: the override wins, otherwise on
  when any of the user's testing groups grants it, otherwise the registry
  default. Overrides and group flags no longer in the registry are ignored.

Adding a flag is a one-object change in the registry — no migration. Clearing a
user's override falls back to their testing groups' grants, then the registry
default, which is **not** the same as setting an override to `false` (a `false`
override is a deliberate opt-out / kill-switch that beats both a group grant and
a GA default flip).

## Where it's enforced and surfaced

- **yucca-api** gates routes with `@RequireFeature('<key>')` stacked on
  `@AuthRoute()` (403 when off), and returns the resolved flags on `GET /auth`
  as `features: Record<string, boolean>` — so web, the orchestrator SDK, and
  the CLI clients all read the same resolved state.
- **Device flow** honors flags too: a non-immich `connection_type` on
  `/auth/oidc/device` fails with `FEATURE_NOT_ENABLED` unless the type's flag
  (`connection-restic`) is on. immich needs no flag.

## Lifecycle (`stage`)

| Stage | Default | Meaning |
|---|---|---|
| `experimental` | off | manual per-user overrides only |
| `beta` | off | manual + cohort enrollment (`features enable-batch`) |
| `ga` | on | default flipped in the registry via a release; `false` overrides act as opt-outs |
| `retired` | — | gate code deleted; prune orphaned override rows |

GA is a code change that ships as a release (matching how prod promotion already
works), not a runtime toggle — so "what does user X get?" is always answerable
from the registry plus their override row.

## Managing flags

Flags are managed through the yucca-api admin entrypoint; FUTO drives it with an internal ops CLI, `yuctl`:

```bash
yuctl features list                          # registry: defaults, stages, override counts
yuctl features users connection-restic          # who has an override, set by whom, why
yuctl users features list <email>            # one user's resolved flags + overrides
yuctl users features set <email> connection-restic on --reason "early access"
yuctl users features clear <email> connection-restic
yuctl features enable-batch connection-restic 50  # oldest 50 users without an override
```

Batch enrollment orders by `users.createdAt` then `id` (users predating the
connection migration share `2026-01-01`, tie-broken by id).

## Testing groups

Early adopters and experimental testers are managed in admin-web under
**Testing groups** (`/testing-groups` on the yucca-api admin entrypoint):

- **Members** — admins add any existing users, optionally emailing each newly
  added one (`testing-group-added`; disabled accounts and bounced/complained
  addresses are skipped). Removing a member or deleting the group takes its
  grants away on the next request.
- **Invite links** — a group can have any number of links, each with an
  optional use limit, expiry and label, revocable on its own. A link opens
  `/testing-groups/join?token=…` in web; a signed-in user joins with one click.
  Links never admit new sign-ups: someone without an account still has to get
  past the allowlist or an invite code. A join takes a row lock on the link, so
  concurrent joins cannot overshoot `maxUses`, and joining a group you are
  already in does not use up the link.
- **Discord tester role** — on a group with it turned on, futo-backups-bot gives
  members with a linked Discord account the `DISCORD_TESTER_ROLE_ID` role within
  a minute and welcomes them in `DISCORD_TESTER_CHANNEL_ID`. The grant and the
  welcome are recorded on `discordLinks.testerRoleGrantedAt` and
  `testerWelcomedAt`, so a failed welcome is retried across bot restarts and each
  user is welcomed once; the bot never removes the role.

## The boundary rule (why this isn't a config junk drawer)

- **env / cluster-settings** = *deployment* config: per-partition, ops-owned,
  needs a deploy to change (e.g. `REDIS_ADDR`, OIDC issuer, replica counts).
- **feature flags** = *per-user product gating*: runtime, admin-owned, no deploy.

A flag never reads from env; an env var never varies per user. Keep them
separate and the system stays legible.
