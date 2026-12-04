import '../../../routes/layout.css';
import type { FilesystemListingResponseDto } from '$lib/fetch-client';
import { configureYucca } from '$lib/providers';
import { beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import PathPickerModal from './PathPickerModal.svelte';

const longFile = `${'very-long-file-name-'.repeat(12)}.jpg`;
const longFolder = 'very-long-folder-name-'.repeat(12);

const listings: Record<string, FilesystemListingResponseDto> = {
  '/': {
    path: '/',
    parent: '/',
    items: [
      { path: '/photos', isDirectory: true },
      { path: `/${longFile}`, isDirectory: false },
      { path: `/${longFolder}`, isDirectory: true },
    ],
  },
  '/photos': {
    path: '/photos',
    parent: '/',
    items: [{ path: '/photos/2024', isDirectory: true }],
  },
};

const handleGetListing = (path = '/') => Promise.resolve(listings[path]);

const button = (name: string) =>
  page.getByRole('button', { name, exact: true });

const open = async (
  props: { allowEmpty?: boolean; initial?: string[] } = {},
) => {
  const onSubmit = vi.fn();
  await render(PathPickerModal, {
    title: 'Backup Paths',
    handleGetListing,
    onSubmit,
    onClose: vi.fn(),
    ...props,
  });
  await expect.element(button('photos')).toBeVisible();
  return onSubmit;
};

beforeEach(() => {
  configureYucca({ api: 'orchestrator', language: 'en' });
});

it('blocks Save until a path is added and explains how to add one', async () => {
  const onSubmit = await open();

  await expect.element(button('Save')).toBeDisabled();
  await expect
    .element(
      page.getByText('Nothing added yet. Press + next to a folder to add it.'),
    )
    .toBeVisible();
  expect(onSubmit).not.toHaveBeenCalled();
});

it('adds the folder being browsed with its own + button', async () => {
  const onSubmit = await open();

  await button('photos').click();
  await expect.element(button('2024')).toBeVisible();
  await button('Add this folder').click();
  await expect.element(button('This folder is added')).toBeDisabled();
  await button('Save').click();

  expect(onSubmit).toHaveBeenCalledWith(['/photos']);
});

it('submits an empty selection when empty is allowed', async () => {
  const onSubmit = await open({ allowEmpty: true });

  await button('Save').click();

  expect(onSubmit).toHaveBeenCalledWith([]);
});

it.each([
  ['file', longFile],
  ['folder', longFolder],
])('keeps the add button on screen next to a long %s name', async (_, name) => {
  await open();

  const label = page.getByTitle(`/${name}`).element();
  const add = button(`Add ${name}`).element();
  const dialog = page.getByRole('dialog').element();

  expect(label.scrollWidth).toBeGreaterThan(label.clientWidth);
  expect(add.getBoundingClientRect().right).toBeLessThanOrEqual(
    dialog.getBoundingClientRect().right,
  );
  expect(add.getBoundingClientRect().width).toBeGreaterThanOrEqual(32);
});

const openAt = (initialPath: string) =>
  render(PathPickerModal, {
    title: 'Exclude',
    initialPath,
    handleGetListing: (path = '/') =>
      listings[path]
        ? Promise.resolve(listings[path])
        : Promise.reject(new Error(`ENOTDIR: ${path}`)),
    onSubmit: vi.fn(),
    onClose: vi.fn(),
  });

it('starts browsing at the initial path', async () => {
  await openAt('/photos');

  await expect.element(button('2024')).toBeVisible();
  await expect.element(button('Go up')).toBeVisible();
});

it('starts at the root when the initial path cannot be listed', async () => {
  await openAt(`/${longFile}`);

  await expect.element(button('photos')).toBeVisible();
});
