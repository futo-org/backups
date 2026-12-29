import { CronJob } from 'cron';

/** Starts a job of the `cron` package the way `@nestjs/schedule` does. */
export const startCron = (cronTime, timeZone, onTick, log, stop) => {
  const tick = () => Promise.resolve(onTick()).catch((error) => log(`failed: ${error.message}`));
  const job = CronJob.from({ cronTime, timeZone, onTick: () => void tick() });
  const { warn } = console;
  const logged = (work) => {
    console.warn = log;
    try {
      return work();
    } finally {
      console.warn = warn;
    }
  };
  const start = job.start.bind(job);
  job.start = () => logged(start);
  job.start();
  stop.addEventListener('abort', () => void job.stop(), { once: true });
};
