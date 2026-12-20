import { expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import BackupStatus from './BackupStatus.svelte';

const unreadable = Array.from({ length: 2928 }, (_, index) => ({
  path: `/target/private/${index}`,
  message: `open /target/private/${index}: permission denied`,
}));

it('groups the files a backup could not read behind one expandable warning', async () => {
  await render(BackupStatus, {
    type: 'backup',
    state: 'warned',
    errors: ['Database dump failed'],
    unreadable,
  });

  await expect
    .element(page.getByText('Completed with 2 warnings.'))
    .toBeVisible();
  await expect.element(page.getByText('Database dump failed')).toBeVisible();
  const summary = page.getByText("2,928 files couldn't be read");
  await expect.element(summary).toBeVisible();
  await expect
    .element(page.getByText('/target/private/0', { exact: true }))
    .not.toBeVisible();

  await summary.click();

  await expect
    .element(page.getByText('/target/private/0', { exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByText('permission denied').first())
    .toBeVisible();
});

it('shows a warning for unreadable files even without other errors', async () => {
  await render(BackupStatus, {
    type: 'backup',
    state: 'warned',
    unreadable: unreadable.slice(0, 1),
  });

  await expect
    .element(page.getByText('Completed with 1 warning.'))
    .toBeVisible();
  await expect.element(page.getByText("1 file couldn't be read")).toBeVisible();
});

const resumedFiles = '1,204 files (3.2 GB) resumed from the interrupted backup';

it.each(['running', 'complete', 'warned'] as const)(
  'shows the files resumed from the interrupted backup in the %s state',
  async (state) => {
    await render(BackupStatus, { type: 'backup', state, resumedFiles });

    await expect.element(page.getByText(resumedFiles)).toBeVisible();
  },
);

it.each(['failed', 'cancelled', 'interrupted'] as const)(
  'leaves out the files resumed from the interrupted backup in the %s state',
  async (state) => {
    await render(BackupStatus, { type: 'backup', state, resumedFiles });

    await expect.element(page.getByText(resumedFiles)).not.toBeInTheDocument();
  },
);

it('mentions no resumed files when the backup resumed none', async () => {
  await render(BackupStatus, { type: 'backup', state: 'complete' });

  await expect
    .element(page.getByText('resumed from the interrupted backup'))
    .not.toBeInTheDocument();
});
