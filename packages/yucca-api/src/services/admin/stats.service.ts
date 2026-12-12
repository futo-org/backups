import { Injectable } from '@nestjs/common';
import { DateTime } from 'luxon';
import { StatsResponseDto } from 'src/dto/admin/stats.dto.js';
import { RepositoryRepository } from 'src/repositories/repository.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';

@Injectable()
export class StatsService {
  constructor(
    private readonly users: UserRepository,
    private readonly repositories: RepositoryRepository,
  ) {}

  async get(): Promise<StatsResponseDto> {
    const now = DateTime.now();
    const [users, byConnectionType, sites] = await Promise.all([
      this.users.stats({ week: now.minus({ weeks: 1 }).toJSDate(), month: now.minus({ months: 1 }).toJSDate() }),
      this.repositories.statsByConnectionType(),
      this.repositories.siteCodes(),
    ]);

    const types = byConnectionType.map((row) => ({
      connectionType: row.connectionType,
      count: Number(row.count),
      sizeBytes: Number(row.sizeBytes),
    }));

    return {
      users: {
        total: Number(users.total),
        disabled: Number(users.disabled),
        createdLastWeek: Number(users.createdLastWeek),
        createdLastMonth: Number(users.createdLastMonth),
      },
      repositories: {
        total: types.reduce((sum, type) => sum + type.count, 0),
        sizeBytes: types.reduce((sum, type) => sum + type.sizeBytes, 0),
        byConnectionType: types,
        siteCodes: sites.map((row) => row.siteCode),
      },
    };
  }
}
