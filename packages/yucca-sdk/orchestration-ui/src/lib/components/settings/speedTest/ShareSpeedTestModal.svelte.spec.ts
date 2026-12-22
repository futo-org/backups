import { futoBackupsGetSpeedTestImage } from '$lib/fetch-client';
import { configureYucca } from '$lib/providers';
import { queryClient } from '$lib/query-client';
import { setLocale } from '@immich/ui';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { speedTestResult } from '../../../../test-mocks/speed-test';
import ShareSpeedTestModal from './ShareSpeedTestModal.svelte';

vi.mock('$lib/fetch-client', { spy: true });

const png = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  ),
  (character) => character.codePointAt(0)!,
);
const images = {
  dark: new Blob([png], { type: 'image/png' }),
  light: new Blob([png, 'light'], { type: 'image/png' }),
};

const open = () =>
  render(ShareSpeedTestModal, { result: speedTestResult(), onClose: vi.fn() });

const button = (name: string) => page.getByRole('button', { name });

beforeEach(() => {
  vi.clearAllMocks();
  setLocale('en-GB');
  queryClient.clear();
  configureYucca({ api: 'orchestrator', language: 'en' });
  vi.mocked(futoBackupsGetSpeedTestImage).mockImplementation(
    (_, { theme = 'dark' } = {}) => Promise.resolve(images[theme]),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('previews the dark image first and switches to the light one', async () => {
  await open();

  await expect
    .element(
      page.getByRole('img', {
        name: 'Speed test result: upload 938 Mbps, download 941 Mbps. Latency 23 ms, jitter 1.4 ms. Latency 85 ms while uploading, 85 ms while downloading',
      }),
    )
    .toBeVisible();
  await expect.element(button('Dark')).toHaveAttribute('aria-pressed', 'true');

  await button('Light').click();

  await expect.element(button('Light')).toHaveAttribute('aria-pressed', 'true');
  await vi.waitFor(() =>
    expect(futoBackupsGetSpeedTestImage).toHaveBeenLastCalledWith('result-1', {
      theme: 'light',
    }),
  );
});

it('saves the image that is shown', async () => {
  const saved: { name: string; image: unknown }[] = [];
  const { mock: objectUrls } = vi.spyOn(URL, 'createObjectURL');
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    const index = objectUrls.results.findIndex(
      ({ value }) => value === this.href,
    );
    saved.push({ name: this.download, image: objectUrls.calls[index][0] });
  });
  await open();
  await button('Light').click();
  await expect.element(button('Save')).toBeEnabled();

  await button('Save').click();

  expect(saved).toHaveLength(1);
  expect(saved[0].name).toBe('futo-backups-speed-test-2026-12-22-light.png');
  expect(saved[0].image).toBe(images.light);
});

it('copies the image where the browser allows it', async () => {
  const write = vi
    .spyOn(navigator.clipboard, 'write')
    .mockResolvedValue(undefined);
  await open();
  await expect.element(button('Copy')).toBeEnabled();

  await button('Copy').click();

  await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
  const [[item]] = write.mock.calls[0];
  expect(item.types).toEqual(['image/png']);
});

it('only offers to save over plain HTTP', async () => {
  vi.stubGlobal('isSecureContext', false);
  await open();

  await expect.element(button('Save')).toBeEnabled();
  await expect.element(button('Copy')).not.toBeInTheDocument();
});

it('says when the image cannot be made', async () => {
  vi.mocked(futoBackupsGetSpeedTestImage).mockRejectedValue(
    Object.assign(new Error('Service Unavailable'), {
      status: 503,
      data: new Blob([
        JSON.stringify({ message: 'The image could not be made' }),
      ]),
    }),
  );
  queryClient.setDefaultOptions({ queries: { retry: false } });
  await open();

  await expect
    .element(page.getByText('The image could not be made'))
    .toBeVisible();
  await expect.element(button('Save')).toBeDisabled();
});
