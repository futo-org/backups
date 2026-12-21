import { LoggerRepository } from '@common/server/otel';
import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DatabaseLock } from 'src/enum.js';
import { workerEnv } from 'src/env.worker.js';
import { DatabaseRepository } from 'src/repositories/database.repository.js';
import { RepositoryRepository } from 'src/repositories/repository.repository.js';
import { RgwFleetRepository } from 'src/repositories/rgwFleet.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';

@Injectable()
export class AccountDeletionService {
  constructor(
    private readonly logger: LoggerRepository,
    private readonly database: DatabaseRepository,
    private readonly users: UserRepository,
    private readonly repositories: RepositoryRepository,
    private readonly fleet: RgwFleetRepository,
  ) {}

  @Cron(CronExpression.EVERY_10_MINUTES)
  async run() {
    await this.database.tryWithLock(DatabaseLock.AccountDeletion, () => this.deleteDue(new Date()));
  }

  async deleteDue(now: Date) {
    const requestedBefore = new Date(now.getTime() - workerEnv.ACCOUNT_DELETION_DELAY_HOURS.toMillis());

    for (const { id } of await this.users.getDueForDeletion(requestedBefore)) {
      try {
        await this.deleteAccount(id);
        this.logger.info(`Deleted account ${id} and its data`);
      } catch (error) {
        this.logger.error(error, `Failed to delete account ${id}; retrying on the next run`);
      }
    }
  }

  private async deleteAccount(userId: string) {
    const repositories = await this.repositories.getStorageByUser(userId);
    const clusters = new Map(this.fleet.clusters().map((cluster) => [cluster.clusterCode, cluster.rgw]));

    for (const { id, storageClusterCode } of repositories) {
      const rgw = clusters.get(storageClusterCode);
      if (!rgw) {
        throw new Error(`No RGW admin endpoint for cluster '${storageClusterCode}' holding repository ${id}`);
      }
      await rgw.purgeBucket(id);
    }

    await this.users.deleteAccount(
      userId,
      repositories.map(({ id }) => id),
    );
  }
}
