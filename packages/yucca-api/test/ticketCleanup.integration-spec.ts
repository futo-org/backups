import { MetricService } from '@common/server/otel';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { TicketAction } from 'src/schema/enum.js';
import { BetaInvitesService } from 'src/services/worker/betaInvites.service.js';
import { InviteMetricsService } from 'src/services/worker/inviteMetrics.service.js';
import { MetricsService } from 'src/services/worker/metrics.service.js';
import { TicketCleanupService } from 'src/services/worker/ticketCleanup.service.js';
import { imports, providers } from '../src/modules/worker.module.js';
import { newMetricServiceMock } from './mocks.js';
import { testUtils } from './testUtils.js';

describe('Ticket cleanup (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports,
      providers: [MetricService, ...providers],
    })
      .overrideProvider(MetricService)
      .useValue(newMetricServiceMock())
      .overrideProvider(MetricsService)
      .useValue({})
      .overrideProvider(BetaInvitesService)
      .useValue({})
      .overrideProvider(InviteMetricsService)
      .useValue({})
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await testUtils.resetDatabase();
  });

  it('deletes expired tickets and keeps live ones', async () => {
    const { user } = await testUtils.createUser();
    const repository = await testUtils.createRepository(user.id);
    const expired = await testUtils.createActiveTicket(user.id, repository.id, TicketAction.DeleteRepository);
    const live = await testUtils.createActiveTicket(user.id, repository.id, TicketAction.DisableWorm);
    await testUtils.expireTicket(expired.id);

    await app.get(TicketCleanupService).deleteExpired();

    await expect(testUtils.getTicketByToken(expired.token)).resolves.toBeUndefined();
    await expect(testUtils.getTicketByToken(live.token)).resolves.toMatchObject({ id: live.id });
  });
});
