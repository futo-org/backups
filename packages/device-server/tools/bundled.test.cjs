const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createRequire } = require('node:module');
const playwright = createRequire(path.resolve(__dirname, '../../web/package.json'))('playwright');
const origin = process.env.DEVICE_TEST_ORIGIN;
const secure = process.env.DEVICE_TEST_PRIVATE;
const cluster = process.env.DEVICE_TEST_CLUSTER;
const prefix = '/api/device-backups/';
const post = (base, from, route = 'api/state', body = {}) =>
  fetch(base + prefix + route, {
    method: 'POST',
    headers: { Origin: from, 'Content-Type': 'application/json', 'X-Futo-Devices': '1' },
    body: JSON.stringify(body),
  });

test('standalone gates devices, including exports, on the host session', { skip: !secure }, async () => {
  assert.equal((await fetch(secure + prefix)).status, 401);
  for (const route of ['api/state', 'api/action', 'download']) {
    assert.equal((await post(secure, secure, route)).status, 401);
  }
});

test('standalone rejects cross-origin changes and has no invite API', { skip: !origin }, async () => {
  for (const from of ['https://other.invalid', 'null']) {
    assert.equal((await post(origin, from)).status, 403);
    assert.equal((await post(origin, from, 'download')).status, 403);
  }
  assert.equal((await post(origin, origin, 'api/unlock')).status, 404);
  const response = await post(origin, origin);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.managed, true);
  assert.equal(data.signedIn, false);
  assert.equal((await post(origin, origin, 'api/action', { action: 'login' })).status, 409);
  assert.equal(data.cache.Enabled, true);
  assert.equal(data.exportPath, '/data/devices/exports');
  const deadline = Date.now() + 10_000;
  let current = data;
  while (!current.scanError && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    current = await (await post(origin, origin)).json();
  }
  assert.match(current.scanError, /usbmuxd/);
});

const openBrowser = async (t) => {
  const browser = await playwright[process.env.DEVICE_BROWSER || 'chromium'].launch({
    executablePath: process.env.DEVICE_BROWSER_PATH,
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1020 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/futo-backups/onboarding', (route) =>
    route.fulfill({
      json: {
        status: 'ready',
        requiresAuthentication: false,
        isAuthenticated: true,
        hasTelemetry: 'full',
        hasBackend: true,
        hasOnboardedKey: true,
        hasBackup: true,
        hasSchedule: true,
        hasSkippedExtraConfig: true,
      },
    }),
  );
  return { page, errors };
};

test('PostgreSQL deployments omit the local worker, dashboard and navigation', { skip: !cluster }, async (t) => {
  assert.equal((await fetch(cluster + prefix)).status, 404);
  for (const route of ['api/state', 'api/action', 'download']) {
    assert.equal((await post(cluster, cluster, route)).status, 404);
  }
  const { page, errors } = await openBrowser(t);
  await page.goto(cluster + '/devices');
  await page.getByText(/Device backups require the built-in database/).waitFor();
  await page.getByRole('link', { name: 'Schedules', exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Devices', exact: true }).count(), 0);
  assert.equal(await page.locator('iframe').count(), 0);
  assert.deepEqual(errors, []);
});

test('open the bundled workspace from Backups and use its controls', { skip: !origin }, async (t) => {
  const { page, errors } = await openBrowser(t);
  await page.goto(origin + '/schedules');
  await page.getByRole('link', { name: 'Devices', exact: true }).click();
  const app = page.frameLocator('iframe[title="iPhone and iPad backups"]');
  await app.getByRole('heading', { name: 'Your devices' }).waitFor();
  await app.getByRole('heading', { name: 'Sign in through FUTO Backups' }).waitFor();
  assert.equal(await app.getByRole('button', { name: 'Sign in to FUTO Cloud' }).count(), 0);
  for (const enabled of [false, true]) {
    await app.getByRole('button', { name: 'Cache settings' }).click();
    const checkbox = app.getByRole('checkbox', { name: 'Cache encrypted backups automatically' });
    assert.equal(await checkbox.isChecked(), !enabled);
    await checkbox.setChecked(enabled);
    await app.getByRole('button', { name: 'Save changes' }).click();
    await app
      .getByText(enabled ? /Automatic cache|Low space · streaming/ : /Cache off/)
      .first()
      .waitFor();
    assert.equal((await (await post(origin, origin)).json()).cache.Enabled, enabled);
  }
  await app.getByRole('button', { name: 'Activity', exact: true }).click();
  await app.getByRole('heading', { name: 'Activity', exact: true }).waitFor();
  await app.getByRole('button', { name: 'Devices', exact: true }).click();
  await app.getByRole('heading', { name: 'Your devices' }).waitFor();
  if (process.env.DEVICE_TEST_SCREENSHOT)
    await page.screenshot({ animations: 'disabled', path: process.env.DEVICE_TEST_SCREENSHOT });
  await page.getByRole('switch', { name: 'Toggle dark theme' }).click();
  await app.locator('html.dark').waitFor({ state: 'attached' });
  if (process.env.DEVICE_TEST_SCREENSHOT)
    await page.screenshot({
      animations: 'disabled',
      path: process.env.DEVICE_TEST_SCREENSHOT.replace('.png', '-dark.png'),
    });
  const pad = { ID: 'c173ca62', Name: 'FUTO Devices test iPad' };
  const phone = { ID: 'f8ba80a6', Name: 'FUTO Devices test iPhone' };
  await page.route(origin + prefix + 'api/state', async (route) => {
    const data = await (await route.fetch()).json();
    await route.fulfill({
      json: {
        ...data,
        signedIn: true,
        account: { ID: 'test', Email: 'family@example.invalid', Selected: pad, Repositories: [pad, phone] },
        scanError: '',
        devices: [
          {
            ID: 'tablet',
            Name: 'Family iPad',
            Paired: true,
            Transport: 'usb',
            Encryption: 1,
            Schedule: '21:30',
            Destination: pad.ID,
          },
          { ID: 'phone', Name: 'Work iPhone', Paired: true, Transport: '', Encryption: 1 },
        ],
        destinations: { tablet: pad, phone },
        unlocked: { [pad.ID]: true, [phone.ID]: true },
      },
    });
  });
  await app.getByRole('heading', { name: 'Family iPad' }).waitFor();
  await app.getByRole('heading', { name: 'Work iPhone' }).waitFor();
  await app.getByRole('button', { name: 'FUTO Cloud settings' }).click();
  const dialog = app.getByRole('dialog');
  await dialog.getByText(/through FUTO Backups/).waitFor();
  assert.equal(await dialog.getByRole('button', { name: 'Sign out' }).count(), 0);
  await dialog.getByText('Family iPad', { exact: true }).waitFor();
  const view = dialog.getByRole('button', { name: 'View', exact: true });
  assert.equal(await view.getAttribute('data-id'), phone.ID);
  if (process.env.DEVICE_TEST_SCREENSHOT)
    await page.screenshot({
      animations: 'disabled',
      path: process.env.DEVICE_TEST_SCREENSHOT.replace('.png', '-two-devices.png'),
    });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  const frame = page.frames().find((item) => item.url() === origin + prefix);
  assert.ok(frame);
  assert.equal(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
});

test(
  'Download ZIP submits a same-origin form to the device server even for a stale export',
  { skip: !origin },
  async (t) => {
    const { page, errors } = await openBrowser(t);
    const snapshot = 'a'.repeat(64);
    const repo = { ID: 'pad', Name: 'FUTO Devices test iPad' };
    await page.route(origin + prefix + 'api/state', async (route) => {
      const state = await (await route.fetch()).json();
      await route.fulfill({
        json: {
          ...state,
          signedIn: true,
          account: { Selected: repo, Repositories: [repo] },
          unlocked: { [repo.ID]: true },
          snapshots: [{ ID: snapshot, Hostname: 'Test iPad', Time: '2026-12-01T01:02:03Z', Summary: {} }],
          exports: { [snapshot]: true },
        },
      });
    });
    await page.goto(origin + '/devices');
    const app = page.frameLocator('iframe[title="iPhone and iPad backups"]');
    await app.getByRole('button', { name: 'Recovery points' }).click();
    await app.getByRole('button', { name: 'Export ready' }).click();
    const download = page.waitForResponse(origin + prefix + 'download');
    await app.getByRole('button', { name: 'Download ZIP' }).click();
    const response = await download;
    assert.equal(await response.request().headerValue('origin'), origin);
    assert.equal(response.request().postDataJSON().snapshot, snapshot);
    assert.equal(response.status(), 403);
    assert.match(await response.text(), /Open this recovery point in the dashboard first/);
    assert.deepEqual(errors, []);
  },
);
