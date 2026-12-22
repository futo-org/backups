const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createRequire } = require('node:module');
const playwright = createRequire(path.resolve(__dirname, '../../web/package.json'))('playwright');
const engine = process.env.DEVICE_BROWSER || 'chromium';

async function openDashboard(t, mode, initial = {}) {
  const browser = await playwright[engine].launch({ executablePath: process.env.DEVICE_BROWSER_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.name));
  const actions = [];
  const state = {
    signedIn: true,
    account: { Email: 'user@example.invalid', Selected: { ID: '' }, Repositories: [] },
    devices: [],
    cache: { Enabled: true, Available: true, Free: 10 * 2 ** 30 },
    ...initial,
  };
  await page.route('**/*', async (route) => {
    const p = new URL(route.request().url()).pathname;
    if (p === '/api/unlock') {
      if (mode === 'expired' && route.request().postDataJSON().key === 'test') {
        return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
      }
      return route.fulfill({ json: { session: 'test' } });
    }
    if (p === '/api/state') return route.fulfill({ json: state });
    if (p === '/api/action') {
      const v = route.request().postDataJSON();
      actions.push(v.action);
      return route.fulfill({ json: true });
    }
    if (['/', '/app.js', '/style.css', '/mark.svg', '/dm-sans.woff2'].includes(p))
      return route.fulfill({ path: path.join(__dirname, '../web', p === '/' ? 'index.html' : p.slice(1)) });
    return route.abort();
  });
  await page.addInitScript((mode) => {
    if (mode === 'denied' || mode === 'modern' || mode === 'delayed') {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text) => {
            if (mode === 'denied') throw new DOMException('denied', 'NotAllowedError');
            if (mode === 'delayed') await new Promise((resolve) => (window.finishCopy = resolve));
            window.copied = text;
          },
        },
      });
    }
    if (mode === 'disabled') document.execCommand = () => false;
    if (mode === 'throws')
      document.execCommand = () => {
        throw Error('blocked');
      };
    if (mode === 'modern')
      document.execCommand = () => {
        window.unexpectedFallback = true;
        return false;
      };
  }, mode);
  await page.goto('http://100.64.0.10:8765/#test');
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  if (mode === 'expired') {
    await page.getByLabel('Dashboard link').fill('http://100.64.0.10:8765/#fresh');
    await click('Unlock');
  }
  await page.getByRole('heading', { name: 'Your devices' }).waitFor();
  assert.equal(new URL(page.url()).hash, '');
  t.after(() => assert.deepEqual(errors, []));
  return { page, click, actions, state };
}

async function dashboard(t, mode) {
  const { page, click, actions } = await openDashboard(t, mode, {
    devices: [{ ID: 'test-device', Name: 'Test iPad', Paired: true, Transport: 'usb', Encryption: 1 }],
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await click('FUTO Cloud settings');
  await page.getByRole('dialog').getByRole('button', { name: 'New repository' }).click();
  const key = await page.locator('.recovery').innerText();
  assert.match(key, /^[a-f0-9]{4}(?:[ \n][a-f0-9]{4}){15}$/);
  const input = page.locator('[name=confirm]');
  await input.fill('draft');
  await click('Copy key');
  assert.equal(await input.inputValue(), 'draft');
  assert.equal(await page.locator('.formerror').innerText(), '');
  assert.deepEqual(actions, []);
  return { page, click, key, input, actions };
}

for (const mode of ['http', 'denied', 'modern', 'disabled', 'throws', 'delayed']) {
  test(engine + ' recovery key / ' + mode, async (t) => {
    const { page, click, key, input, actions } = await dashboard(t, mode);
    if (mode === 'delayed') {
      await click('Cancel');
      await page.evaluate(() => window.finishCopy());
      await page.locator('dialog').waitFor({ state: 'hidden' });
      assert.equal(await page.locator('dialog').isVisible(), false);
      return;
    }
    if (mode === 'disabled' || mode === 'throws') {
      assert.equal(
        await page.evaluate(() => String(window.getSelection()) === document.querySelector('.recovery').textContent),
        true,
      );
      assert.match(await page.locator('[data-copy-status]').innerText(), /Ctrl\+C/);
      assert.doesNotMatch(await page.locator('[data-act=copy]').innerText(), /Copied/);
      return;
    }
    await page.locator('[data-copy-status]').filter({ hasText: 'Copied' }).waitFor();
    if (mode === 'modern') {
      assert.equal(
        await page.evaluate(
          () => window.copied === document.querySelector('.recovery').textContent && !window.unexpectedFallback,
        ),
        true,
      );
      return;
    }
    if (mode === 'http') assert.equal(await page.evaluate(() => !window.isSecureContext && !navigator.clipboard), true);
    await input.fill('');
    await input.press('ControlOrMeta+v');
    assert.ok((await input.inputValue()) === key, 'Pasting should reproduce all four lines exactly');
    await click('Create repository');
    await page.locator('dialog').waitFor({ state: 'hidden' });
    assert.deepEqual(actions, ['create']);
  });
}

test(engine + ' mismatched confirmation stays local and cancellation clears the key', async (t) => {
  const { page, click, input, actions, key } = await dashboard(t, 'modern');
  await input.fill('0000');
  await click('Create repository');
  await page.getByText('The keys do not match.').waitFor();
  assert.deepEqual(actions, []);
  await click('Cancel');
  await page.locator('.recovery').waitFor({ state: 'detached' });
  assert.ok(!(await page.locator('body').textContent()).includes(key));
  await click('FUTO Cloud settings');
  await page.getByRole('dialog').getByRole('button', { name: 'New repository' }).click();
  assert.ok((await page.locator('.recovery').innerText()) !== key);
  assert.equal(await input.inputValue(), '');
});

test(engine + ' USB backup requires confirmation and resumes a pending upload without the device', async (t) => {
  const d = { ID: 'test-device', Name: 'Test iPad', Paired: true, Encryption: 1, Transport: 'usb' };
  const { page, click, actions, state } = await openDashboard(t, 'backup', {
    devices: [d],
    account: { Selected: { ID: 'other', Name: 'Other repository' } },
    destinations: { [d.ID]: { ID: 'repo', Name: 'Selected repository' } },
    unlocked: { repo: true },
  });
  await click('Back up now');
  assert.match(await page.locator('dialog').innerText(), /USB.*Selected repository.*cache encrypted data/);
  assert.deepEqual(actions, []);
  const nextAction = () =>
    page.waitForResponse((r) => r.url().endsWith('/api/action')).then((r) => r.request().postDataJSON());
  const started = nextAction();
  await click('Start backup');
  assert.deepEqual(await started, { action: 'backup', device: d.ID, repo: 'repo', full: false });
  await page.locator('dialog').waitFor({ state: 'hidden' });
  d.Transport = '';
  state.uploads = [{ Device: d.ID, Name: d.Name, Repository: 'repo', Cache: 'pending', Cached: 1024, Paused: true }];
  await page.reload();
  await page.getByText(/You can disconnect it/).waitFor();
  assert.equal(await page.locator('[data-act=backup]').count(), 0);
  const resumed = nextAction();
  await click('Resume upload');
  assert.deepEqual(await resumed, { action: 'upload', repo: 'repo', job: 'pending' });
  assert.deepEqual(actions, ['backup', 'upload']);
});

test(engine + ' failed initial unlock allows a fresh link', async (t) => {
  await openDashboard(t, 'expired');
});

test(engine + ' polling restores modal focus and dark buttons retain contrast', async (t) => {
  const { page, click, state } = await openDashboard(t, 'backup');
  await page.emulateMedia({ colorScheme: 'dark' });
  await click('Cache settings');
  const close = page.getByRole('button', { name: 'Close', exact: true });
  await close.hover();
  await page.waitForFunction(
    () => {
      const s = getComputedStyle(document.querySelector('dialog .plain'));
      return s.backgroundColor === 'rgb(54, 57, 57)' && s.color === 'rgb(245, 245, 244)';
    },
    null,
    { timeout: 4000 },
  );
  state.warning = 'New status while dialog is open';
  await page.getByText(state.warning).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[data-act=storage]:focus').waitFor();
});

test(engine + ' low space and cache opt-out preserve the selected repository', async (t) => {
  const { page, click, actions, state } = await openDashboard(t, 'backup', {
    account: { Selected: { ID: 'other', Name: 'Other repository' } },
    destinations: { test: { ID: 'one', Name: 'First repository' } },
    unlocked: { one: true },
    cache: { Enabled: true, Available: false, Reserve: 5 * 2 ** 30, Free: 2 ** 30 },
    devices: [{ ID: 'test', Name: 'iPad', Transport: 'wifi', Paired: true, Encryption: 1 }],
    uploads: [{ Device: 'other', Name: 'iPhone', Repository: 'two', Cache: 'another', Cached: 1024 }],
  });
  await page.getByText(/Low space · streaming/).waitFor();
  assert.equal(await page.locator('[data-act=upload]').count(), 0);
  await click('Back up now');
  assert.match(await page.locator('dialog').innerText(), /Wi-Fi.*First repository.*stream directly/);
  const start = async () => {
    const sent = page.waitForRequest((r) => r.url().endsWith('/api/action'));
    await click('Start backup');
    assert.deepEqual((await sent).postDataJSON(), { action: 'backup', device: 'test', repo: 'one', full: false });
    await page.locator('dialog').waitFor({ state: 'hidden' });
  };
  await start();
  await click('Cache settings');
  await page.getByRole('checkbox').uncheck();
  const response = page.waitForResponse((r) => r.url().endsWith('/api/action'));
  await click('Save changes');
  assert.deepEqual((await response).request().postDataJSON(), { action: 'cache', disabled: true });
  state.cache.Enabled = false;
  await page.getByText(/Cache off/).waitFor();
  await click('Back up now');
  await start();
  assert.deepEqual(actions, ['backup', 'cache', 'backup']);
});

test(engine + ' shows confirmed cloud bytes alongside the growing cache before the total is known', async (t) => {
  const gib = 2 ** 30;
  const active = {
    Action: 'backup',
    Name: 'Test iPad',
    Phase: 'Caching on this server and uploading to FUTO Cloud',
    Caching: true,
    Received: 9 * gib,
    Cached: 8 * gib,
    Uploaded: 0,
    Added: 7 * gib,
  };
  const { page, actions } = await openDashboard(t, 'backup', { active });
  const progress = page.locator('.progress');
  const cloud = progress.locator('.cell').filter({ hasText: 'Uploaded to FUTO Cloud' });
  await cloud.getByText('0 B', { exact: true }).waitFor();
  assert.match(await progress.innerText(), /9 GiB/);
  assert.match(await progress.innerText(), /8 GiB/);
  assert.doesNotMatch(await progress.innerText(), /7 GiB|%|disconnect/);
  assert.equal(await progress.locator('progress').getAttribute('value'), null);
  active.Uploaded = 2 * gib;
  await cloud.getByText('2 GiB', { exact: true }).waitFor();
  for (const width of [360, 1120]) {
    await page.setViewportSize({ width, height: 800 });
    assert.ok(await progress.evaluate((el) => el.scrollWidth <= el.clientWidth));
  }
  Object.assign(active, { Uploading: true, Streamed: 2 * gib, Spilled: true, Uploaded: 5 * gib });
  await progress.getByText(/You can disconnect/).waitFor();
  assert.match(await cloud.innerText(), /5 GiB of 10 GiB.*50%/);
  assert.equal(await progress.getByRole('progressbar').evaluate((el) => el.position), 0.5);
  assert.deepEqual(actions, []);
});

test(engine + ' shows direct uploads, resumed uploads and pending cloud progress separately', async (t) => {
  const active = { Action: 'backup', Name: 'Test iPhone', Received: 32768, Added: 16384, Uploaded: 8192 };
  const { page, state, actions } = await openDashboard(t, 'backup', { active });
  const progress = page.locator('.progress');
  await progress.getByText('8 KiB', { exact: true }).waitFor();
  assert.doesNotMatch(await progress.innerText(), /Cached|16 KiB|disconnect/);
  state.active = { Action: 'upload', Uploading: true, Name: 'Test iPhone', Uploaded: 4095, Cached: 4096 };
  await page.reload();
  await progress.getByText(/99%/).waitFor();
  assert.doesNotMatch(await progress.innerText(), /100%|Received from device/);
  state.active = null;
  state.uploads = [
    {
      Device: 'other',
      Name: 'Test iPhone',
      Repository: 'test',
      Cache: 'pending',
      Paused: true,
      Cached: 4096,
      Uploaded: 2048,
    },
  ];
  await page.reload();
  await page
    .locator('.queued')
    .getByText(/2 KiB of 4 KiB uploaded to FUTO Cloud/)
    .waitFor();
  assert.deepEqual(actions, []);
});

test(engine + ' bundled cloud uses the app login and keeps device schedules independent', async (t) => {
  const { page, click, actions, state } = await openDashboard(t, 'modern', {
    managed: true,
    signedIn: false,
    devices: ['pad', 'phone'].map((ID) => ({ ID, Name: 'Family', Paired: true, Encryption: 1, Transport: 'usb' })),
  });
  await page.getByText('Sign in through FUTO Backups').waitFor();
  await click('FUTO Cloud settings');
  assert.equal(await page.locator('[data-act=login]').count(), 0);
  await page.keyboard.press('Escape');
  state.signedIn = true;
  state.account = {
    ID: 'owner',
    Email: 'shared@example.invalid',
    Selected: { ID: 'B', Name: 'Phone' },
    Repositories: [
      { ID: 'A', Name: 'Pad' },
      { ID: 'B', Name: 'Phone' },
    ],
  };
  state.destinations = { pad: { ID: 'A', Name: 'Pad' }, phone: { ID: 'B', Name: 'Phone' } };
  state.unlocked = { A: true, B: true };
  await page.reload();
  await click('FUTO Cloud settings');
  await page.getByText(/through FUTO Backups/).waitFor();
  assert.equal(await page.locator('[data-act=logout]').count(), 0);
  await page.keyboard.press('Escape');
  for (const id of ['pad', 'phone']) {
    await page.locator('[data-act=schedule][data-id=' + id + ']').click();
    const saved = page.waitForRequest((r) => r.url().endsWith('/api/action'));
    await click('Save schedule');
    assert.deepEqual((await saved).postDataJSON(), {
      action: 'schedule',
      device: id,
      repo: state.destinations[id].ID,
      time: '02:00',
    });
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
  }
  assert.deepEqual(actions, ['schedule', 'schedule']);
});

test(engine + ' opens a saved repository and exports only the confirmed recovery point', async (t) => {
  const repository = { ID: 'pad', Name: 'Test iPad' };
  const snapshot = 'b'.repeat(64);
  const { page, click, actions, state } = await openDashboard(t, 'modern', {
    account: { Selected: { ID: 'other' }, Repositories: [{ ID: 'other', Name: 'Other' }, repository] },
    unlocked: { other: true },
    exports: {},
  });
  await click('FUTO Cloud settings');
  await click('Open');
  const key = 'abcd'.repeat(16);
  await page.getByLabel('Recovery key').fill(key);
  const submitted = () => page.waitForRequest((r) => r.url().endsWith('/api/action'));
  const opened = submitted();
  page.on('request', (r) => {
    if (r.url().endsWith('/api/action') && r.postDataJSON().action === 'open') {
      state.account.Selected = repository;
      state.unlocked.pad = true;
      state.snapshots = ['a'.repeat(64), snapshot].map((ID) => ({
        ID,
        Hostname: 'Test iPad',
        Time: '2026-12-01T01:02:03Z',
        Summary: { total_bytes_processed: 2048, data_added: 1024 },
      }));
    }
  });
  await click('Open repository');
  assert.deepEqual((await opened).postDataJSON(), { action: 'open', repo: repository.ID, key });
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await click('Recovery points');
  const point = page.locator('.listrow').filter({ hasText: snapshot.slice(0, 8) });
  await point.getByRole('button', { name: 'Export' }).click();
  await click('Cancel');
  assert.deepEqual(actions, ['open']);
  await point.getByRole('button', { name: 'Export' }).click();
  await page
    .getByRole('dialog')
    .getByText(/Restore and verify recovery point/)
    .waitFor();
  assert.deepEqual(actions, ['open']);
  const exported = submitted();
  await click('Restore and verify');
  assert.deepEqual((await exported).postDataJSON(), { action: 'export', repo: repository.ID, snapshot });
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.deepEqual(actions, ['open', 'export']);
});

test(engine + ' a locked destination blocks keyboard scheduling but allows switching to manual', async (t) => {
  const { page, click, actions } = await openDashboard(t, 'modern', {
    devices: [{ ID: 'pad', Name: 'iPad', Paired: true, Schedule: '02:00', Destination: 'repo' }],
    destinations: { pad: { ID: 'repo', Name: 'Pad' } },
    unlocked: {},
  });
  await click('Paused');
  assert.equal(await page.getByRole('button', { name: 'Save schedule' }).count(), 0);
  await page.locator('dialog input[name=time]').press('Enter');
  await page.locator('dialog form').evaluate((form) => form.requestSubmit());
  assert.deepEqual(actions, []);
  const manual = page.waitForRequest((r) => r.url().endsWith('/api/action'));
  await click('Switch to manual');
  assert.deepEqual((await manual).postDataJSON(), { action: 'schedule', device: 'pad' });
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.deepEqual(actions, ['schedule']);
});
