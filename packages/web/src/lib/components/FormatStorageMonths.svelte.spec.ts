import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { describe, expect, it } from 'vitest';
import FormatStorageMonths from './FormatStorageMonths.svelte';

describe('storage months', () => {
  it.each([
    { megabyteMonths: 0, shown: '0 MiB-months' },
    { megabyteMonths: 1023, shown: '1,023 MiB-months' },
    { megabyteMonths: 1024, shown: '1 GiB-months' },
    { megabyteMonths: 135_986, shown: '132.8 GiB-months' },
    { megabyteMonths: 1_065_183, shown: '1.02 TiB-months' },
  ])(
    'shows $megabyteMonths megabyte-months as $shown',
    async ({ megabyteMonths, shown }) => {
      await render(FormatStorageMonths, { megabyteMonths });

      await expect
        .element(page.getByText(shown, { exact: true }))
        .toBeInTheDocument();
    },
  );
});
