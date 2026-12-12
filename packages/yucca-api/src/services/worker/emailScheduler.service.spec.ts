import { jest } from '@jest/globals';
import { env } from 'src/env.js';
import { EmailService } from 'src/services/email.service.js';
import { EmailSchedulerService } from './emailScheduler.service.js';

describe(EmailSchedulerService.name, () => {
  const interval = env.EMAIL_SCHEDULER_INTERVAL_MS;
  const mocks = {
    email: { runDueCampaigns: jest.fn<EmailService['runDueCampaigns']>() },
    logger: { error: jest.fn() },
  };
  let sut: EmailSchedulerService;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.resetAllMocks();
    mocks.email.runDueCampaigns.mockResolvedValue();
    sut = new EmailSchedulerService(mocks.email as never, mocks.logger as never);
  });

  afterEach(() => {
    sut.onApplicationShutdown();
    env.EMAIL_SCHEDULER_INTERVAL_MS = interval;
    jest.useRealTimers();
  });

  it('sends due campaigns on every interval', () => {
    env.EMAIL_SCHEDULER_INTERVAL_MS = 1000;
    sut.onApplicationBootstrap();

    jest.advanceTimersByTime(3000);

    expect(mocks.email.runDueCampaigns).toHaveBeenCalledTimes(3);
  });

  it('never sends when the interval is 0', () => {
    env.EMAIL_SCHEDULER_INTERVAL_MS = 0;
    sut.onApplicationBootstrap();

    jest.advanceTimersByTime(60_000);

    expect(mocks.email.runDueCampaigns).not.toHaveBeenCalled();
  });

  it('stops sending after shutdown', () => {
    env.EMAIL_SCHEDULER_INTERVAL_MS = 1000;
    sut.onApplicationBootstrap();
    sut.onApplicationShutdown();

    jest.advanceTimersByTime(3000);

    expect(mocks.email.runDueCampaigns).not.toHaveBeenCalled();
  });
});
