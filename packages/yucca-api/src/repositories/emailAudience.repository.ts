import { Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { DB } from 'src/schema/index.js';
import { chunked } from 'src/utils/chunked.js';

export interface AudienceMember {
  email: string;
  name: string;
  userId: string | null;
}

export interface Recipient extends AudienceMember {
  inviteCode: string | null;
}

@Injectable()
export class EmailAudienceRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  private users(includeDisabled: boolean) {
    return this.db
      .selectFrom('users')
      .select(['users.email', 'users.name', 'users.id as userId'])
      .$if(!includeDisabled, (qb) => qb.where('users.disabled', '=', false));
  }

  allUsers(includeDisabled: boolean): Promise<AudienceMember[]> {
    return this.users(includeDisabled).execute();
  }

  usersByIds(ids: string[]): Promise<AudienceMember[]> {
    if (ids.length === 0) {
      return Promise.resolve([]);
    }
    return this.users(true).where('users.id', 'in', ids).execute();
  }

  usersByEmails(emails: string[]): Promise<AudienceMember[]> {
    if (emails.length === 0) {
      return Promise.resolve([]);
    }
    return this.users(true)
      .where(sql<string>`lower("users"."email")`, 'in', emails)
      .execute();
  }

  usersWithFlag(
    flag: string,
    enabledByDefault: boolean,
    grantingStages: string[],
    includeDisabled: boolean,
  ): Promise<AudienceMember[]> {
    return this.users(includeDisabled)
      .where((eb) => {
        const override = (value: boolean) =>
          eb
            .selectFrom('userFeatureFlagOverride')
            .select('userFeatureFlagOverride.id')
            .whereRef('userFeatureFlagOverride.userId', '=', 'users.id')
            .where('userFeatureFlagOverride.flag', '=', flag)
            .where('userFeatureFlagOverride.value', '=', value);
        if (enabledByDefault) {
          return eb.not(eb.exists(override(false)));
        }
        const testingGroupGrant = eb
          .selectFrom('testingGroupMembers')
          .innerJoin('testingGroups', 'testingGroups.id', 'testingGroupMembers.testingGroupId')
          .select('testingGroupMembers.id')
          .whereRef('testingGroupMembers.userId', '=', 'users.id')
          .where((group) =>
            group.or([
              group(group.val(flag), '=', group.fn.any('testingGroups.flags')),
              ...(grantingStages.length > 0 ? [group('testingGroups.stage', 'in', grantingStages)] : []),
            ]),
          );
        return eb.or([
          eb.exists(override(true)),
          eb.and([eb.exists(testingGroupGrant), eb.not(eb.exists(override(false)))]),
        ]);
      })
      .execute();
  }

  usersWithConnectionTypes(types: string[], includeDisabled: boolean): Promise<AudienceMember[]> {
    return this.users(includeDisabled)
      .where(({ exists, selectFrom }) =>
        exists(
          selectFrom('connections')
            .select('connections.id')
            .whereRef('connections.userId', '=', 'users.id')
            .where('connections.type', 'in', types),
        ),
      )
      .execute();
  }

  allowlistPending(): Promise<AudienceMember[]> {
    return this.db
      .selectFrom('userAllowlist')
      .select(['userAllowlist.email'])
      .where('userAllowlist.email', 'is not', null)
      .where('userAllowlist.inviteUsed', '=', false)
      .where(({ exists, not, selectFrom }) =>
        not(
          exists(
            selectFrom('users')
              .select('users.id')
              .where(sql<string>`lower("users"."email")`, '=', sql<string>`lower("userAllowlist"."email")`),
          ),
        ),
      )
      .execute()
      .then((rows) => rows.map((row) => ({ email: row.email!, name: '', userId: null })));
  }

  async pendingInviteCodes(emails: string[]): Promise<Map<string, string>> {
    const codes = new Map<string, string>();
    for (const chunk of chunked(emails)) {
      const rows = await this.db
        .selectFrom('userAllowlist')
        .select([sql<string>`lower("userAllowlist"."email")`.as('email'), 'userAllowlist.inviteCode'])
        .where(sql<string>`lower("userAllowlist"."email")`, 'in', chunk)
        .where('userAllowlist.inviteUsed', '=', false)
        .execute();
      for (const row of rows) {
        codes.set(row.email, row.inviteCode);
      }
    }
    return codes;
  }
}
