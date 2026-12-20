import { BadRequestException } from '@nestjs/common';
import type { Kysely } from 'kysely';
import type { DB } from 'src/schema/index.js';
import type { Candidate } from 'src/schema/tables/import.table.js';

export const defaultLimitTB = 10;
export const terabyte = 1_000_000_000_000;
export const activeLifetime = 7 * 24 * 3_600_000;
export const workerNode = '@worker';

export async function limitFor(db: Kysely<DB>, userId: string) {
  const latest = await db
    .selectFrom('importActions')
    .select(['limitTB', 'staffSub', 'reason', 'createdAt'])
    .where('userId', '=', userId)
    .where('action', '=', 'limit')
    .orderBy('createdAt', 'desc')
    .limit(1)
    .executeTakeFirst();
  return {
    limitTB: latest?.limitTB ?? defaultLimitTB,
    defaultLimitTB,
    lastChange: latest
      ? { staffSub: latest.staffSub, reason: latest.reason, at: latest.createdAt.toISOString() }
      : null,
  };
}

export async function requireWithinLimit(db: Kysely<DB>, userId: string, items: Candidate[]) {
  const { limitTB } = await limitFor(db, userId);
  if (items.reduce((sum, item) => sum + item.bytes, 0) > limitTB * terabyte) {
    throw new BadRequestException(
      `Your import limit is ${limitTB} TB. Request an increase from support or select fewer repositories.`,
    );
  }
}

export async function queueMode(db: Kysely<DB>) {
  const latest = await db
    .selectFrom('importActions')
    .select(['action', 'id'])
    .where('action', 'in', ['drain', 'open', 'stop', 'clear'])
    .orderBy('createdAt', 'desc')
    .limit(1)
    .executeTakeFirst();
  return {
    paused: !!latest && latest.action !== 'open',
    recovering: latest?.action === 'clear',
    emergencyStopId: latest?.action === 'stop' ? latest.id : null,
  };
}

export async function emergencyEpoch(db: Kysely<DB>) {
  return db
    .selectFrom('importActions')
    .select(['action', 'id'])
    .where('action', 'in', ['stop', 'clear'])
    .orderBy('createdAt', 'desc')
    .limit(1)
    .executeTakeFirst();
}

export async function draining(db: Kysely<DB>) {
  const { paused } = await queueMode(db);
  return process.env.IMPORT_DRAIN === 'true' || paused;
}
