import { AccountDeletionService as OriginalAccountDeletion } from '@oracle/services/worker/accountDeletion.service.ts';
import { BackupOverdueService as OriginalBackupOverdue } from '@oracle/services/worker/backupOverdue.service.ts';
import { BetaInvitesService as OriginalBetaInvites } from '@oracle/services/worker/betaInvites.service.ts';
import { BillingMetricsService as OriginalBillingMetrics } from '@oracle/services/worker/billingMetrics.service.ts';
import { BillingNoticeService as OriginalBillingNotice } from '@oracle/services/worker/billingNotice.service.ts';
import { BillingUsageJobService as OriginalBillingUsageJob } from '@oracle/services/worker/billingUsageJob.service.ts';
import { EmailSchedulerService as OriginalEmailScheduler } from '@oracle/services/worker/emailScheduler.service.ts';
import { InviteMetricsService as OriginalInviteMetrics } from '@oracle/services/worker/inviteMetrics.service.ts';
import { MetricsService as OriginalMetrics } from '@oracle/services/worker/metrics.service.ts';
import { StorageOfferEmailService as OriginalStorageOfferEmail } from '@oracle/services/worker/storageOfferEmail.service.ts';
import { TicketCleanupService as OriginalTicketCleanup } from '@oracle/services/worker/ticketCleanup.service.ts';
import { AccountDeletionService } from 'src/services/worker/accountDeletion.service.js';
import { BackupOverdueService } from 'src/services/worker/backupOverdue.service.js';
import { BetaInvitesService } from 'src/services/worker/betaInvites.service.js';
import { BillingMetricsService } from 'src/services/worker/billingMetrics.service.js';
import { BillingNoticeService } from 'src/services/worker/billingNotice.service.js';
import { BillingUsageJobService } from 'src/services/worker/billingUsageJob.service.js';
import { EmailSchedulerService } from 'src/services/worker/emailScheduler.service.js';
import { InviteMetricsService } from 'src/services/worker/inviteMetrics.service.js';
import { MetricsService } from 'src/services/worker/metrics.service.js';
import { StorageOfferEmailService } from 'src/services/worker/storageOfferEmail.service.js';
import { TicketCleanupService } from 'src/services/worker/ticketCleanup.service.js';
import { stopDate } from '../../js/clock.mjs';
import { portrait, settle } from '../../js/outcome.mjs';
import { NOW } from '../../js/services.mjs';

const CRON_OPTIONS = 'SCHEDULE_CRON_OPTIONS';
const SERVICES = [
  [OriginalAccountDeletion, AccountDeletionService],
  [OriginalBackupOverdue, BackupOverdueService],
  [OriginalBetaInvites, BetaInvitesService],
  [OriginalBillingMetrics, BillingMetricsService],
  [OriginalBillingNotice, BillingNoticeService],
  [OriginalBillingUsageJob, BillingUsageJobService],
  [OriginalEmailScheduler, EmailSchedulerService],
  [OriginalInviteMetrics, InviteMetricsService],
  [OriginalMetrics, MetricsService],
  [OriginalStorageOfferEmail, StorageOfferEmailService],
  [OriginalTicketCleanup, TicketCleanupService],
];

const SYNCHRONOUS = { isEnabled: () => true, getGauge: () => ({ record: () => {} }), error: () => {} };

/** A service whose dependencies fail at once, and the calls it makes until then. */
const create = (Service) => {
  const calls = [];
  const dependency = new Proxy(
    {},
    {
      get: (_, name) =>
        ['then', 'subscribe'].includes(name) || typeof name !== 'string'
          ? undefined
          : (...parameters) => {
              calls.push([name, portrait(parameters)]);
              if (name in SYNCHRONOUS) {
                return SYNCHRONOUS[name]();
              }
              return Promise.reject(new Error('stop'));
            },
    },
  );
  const service = new Service(...Array.from({ length: 10 }, () => dependency));
  calls.length = 0;
  return { calls, service };
};

// The parts of a method that run in parallel fail in no fixed order.
const inAnyOrder = (calls) => calls.map((call) => JSON.stringify(call)).toSorted();

const jobsOf = (Service) =>
  Object.getOwnPropertyNames(Service.prototype)
    .filter((method) => Reflect.hasMetadata(CRON_OPTIONS, Service.prototype[method]))
    .map((method) => ({ method, ...Reflect.getMetadata(CRON_OPTIONS, Service.prototype[method]) }));

describe('cron jobs of the worker', () => {
  beforeAll(() => stopDate(NOW));

  it('covers every decorated method', () => {
    expect(SERVICES.flatMap(([Original]) => jobsOf(Original))).toHaveLength(13);
  });

  it.each(SERVICES.map(([Original, Ported]) => [Original.name, Original, Ported]))(
    '%s runs its methods at the times of the decorators',
    async (_, Original, Ported) => {
      const jobs = jobsOf(Original);
      const ported = create(Ported).service.cronJobs();
      expect(ported.map(({ cronTime, timeZone }) => ({ cronTime, timeZone }))).toEqual(
        jobs.map(({ cronTime, timeZone }) => ({ cronTime, timeZone })),
      );
      for (const [index, { method }] of jobs.entries()) {
        const [expected, actual] = [create(Original), create(Ported)];
        const wanted = await settle(() => expected.service[method]());
        expect(await settle(() => actual.service.cronJobs()[index].onTick())).toEqual(wanted);
        expect(inAnyOrder(actual.calls)).toEqual(inAnyOrder(expected.calls));
        expect(expected.calls).not.toEqual([]);
      }
    },
  );
});
