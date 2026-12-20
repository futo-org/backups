import { expect, test } from '@playwright/test';

test('imports only selected repositories after billing and pause confirmation', async ({
  page,
}) => {
  const now = Date.now();
  await page.clock.install({ time: new Date(now) });
  let expires = now + 10 * 60_000;
  let offline = false;
  let connected = false;
  let limitTB = 10;
  let paid = false;
  let started = false;
  let cancelled = false;
  const items = ['studio-mac/', 'home-server/', 'archive/'].map(
    (prefix, index) => ({
      prefix,
      id: String(index),
      reason: index === 2 ? 'locked' : '',
      bytes: (index === 0 ? 8 : 4) * 1e12,
      snapshots: index === 0 ? 128 : 28,
      count: 600,
    }),
  );
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let json: object = {};
    if (path === '/api/auth') {
      json = {
        id: 'test',
        email: 'test@example.org',
        name: 'Test',
        features: {
          billing: true,
          'restic-import': true,
          'connection-restic': true,
        },
      };
    } else if (path === '/api/imports') {
      if (offline) return route.abort();
      json = {
        limitTB,
        draining: false,
        scans: connected
          ? [
              {
                id: 'scan',
                bucket: 'my-backups',
                region: 'eu-central-003',
                provider: 'b2',
                prefix: 'restic/',
                state: started ? 'submitted' : 'complete',
                items,
                jobs: started
                  ? [
                      {
                        name: 'Studio Mac',
                        state: 'copying',
                        transferred: 204.8e9,
                        candidateId: '0',
                        id: 'a',
                      },
                      {
                        name: 'Home server',
                        state: cancelled ? 'cleanup' : 'queued',
                        transferred: 0,
                        candidateId: '1',
                        id: 'b',
                      },
                    ]
                  : [],
              },
            ]
          : [],
      };
    } else if (path === '/api/imports/scans') {
      connected = true;
      json = { id: 'scan' };
    } else if (path === '/api/imports/scan/quote') {
      expect(request.postDataJSON()).toEqual({ selection: ['0', '1'] });
      json = {
        id: 'q',
        expires,
        billingReady: paid,
        amount: 200,
        currency: 'usd',
        site: 'Falkenstein',
      };
    } else if (path === '/api/imports/scan/start') {
      expect(paid).toBe(true);
      expect(request.postDataJSON()).toEqual({ quoteId: 'q', paused: true });
      started = true;
      json = { id: 'scan' };
    } else if (path === '/api/imports/jobs/b/cancel') {
      cancelled = true;
      json = { id: 'b' };
    } else if (path.includes('announcement')) {
      json = { announcements: [] };
    } else if (path.includes('family')) {
      json = { members: [] };
    }
    await route.fulfill({
      json,
      status: request.method() === 'POST' ? 201 : 200,
    });
  });
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  await page.goto(
    new URL(
      '/dashboard/backups/import',
      process.env.IMPORT_WEB_TEST_URL ?? 'http://localhost:36033',
    ).href,
  );
  await expect(
    page.getByText(/Pause backups, pruning and all other changes/),
  ).toBeVisible();
  const inputs = page.locator('form input');
  for (const [index, value] of [
    'my-backups',
    'eu-central-003',
    'example',
    'fixture-secret',
    'restic/',
  ].entries()) {
    await inputs.nth(index).fill(value);
  }
  await button('Find repositories').click();
  const boxes = page.getByRole('checkbox');
  await expect(boxes.nth(2)).toBeDisabled();
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await expect(button('Review import')).toBeDisabled();
  await expect(
    page.getByRole('link', { name: /Request a higher limit/ }),
  ).toHaveAttribute('href', 'https://discord.immich.app');
  await expect(page.getByText('Over your 10 TB limit')).toBeVisible();
  limitTB = 12;
  await button('Check limit').click();
  await expect(page.getByText('Your limit is 12 TB per import.')).toBeVisible();
  await button('Review import').click();
  await expect(button('Start import')).toBeDisabled();
  paid = true;
  await button('Check billing').click();
  await expect(button('Check billing')).toBeHidden();
  await expect(button('Start import')).toBeDisabled();
  await boxes.first().check();
  await expect(button('Start import')).toBeEnabled();
  await page.clock.fastForward(10 * 60_000);
  await expect(page.getByText(/This estimate has expired/)).toBeVisible();
  await expect(boxes.first()).not.toBeChecked();
  await expect(button('Start import')).toBeDisabled();
  expires += 10 * 60_000;
  await button('Refresh estimate').click();
  await expect(page.getByText(/This estimate has expired/)).toBeHidden();
  await expect(button('Start import')).toBeDisabled();
  await boxes.first().check();
  await button('Start import').click();
  await expect(button('Cancel')).toHaveCount(2);
  offline = true;
  await page.clock.fastForward(5000);
  await expect(page.getByText(/Connection lost/)).toBeVisible();
  offline = false;
  await page.clock.fastForward(5000);
  await expect(page.getByText(/Connection lost/)).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await button('Cancel').last().click();
  await button('Cancel transfer').click();
  await expect(page.getByText('Removing partial copy')).toBeVisible();
  await expect(page.getByText('Copying', { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => document.body.scrollWidth <= innerWidth),
  ).toBe(true);
});
