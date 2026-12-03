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
    title: 'Backup completed with warnings',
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
    .element(page.getByText('/target/private/0', { exact: true }))
    .toHaveAttribute('title', 'open /target/private/0: permission denied');
});

it('shows a warning for unreadable files even without other errors', async () => {
  await render(BackupStatus, {
    title: 'Backup completed with warnings',
    type: 'backup',
    state: 'warned',
    unreadable: unreadable.slice(0, 1),
  });

  await expect
    .element(page.getByText('Completed with 1 warning.'))
    .toBeVisible();
  await expect.element(page.getByText("1 file couldn't be read")).toBeVisible();
});
