import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { describe, expect, it } from 'vitest';
import FormatStorageMonths from './FormatStorageMonths.svelte';

describe('storage months', () => {
  it.each([
    { megabyteMonths: 0, shown: '0 MB-months' },
    { megabyteMonths: 999, shown: '999 MB-months' },
    { megabyteMonths: 1000, shown: '1 GB-months' },
    { megabyteMonths: 1023, shown: '1.02 GB-months' },
    { megabyteMonths: 1024, shown: '1.02 GB-months' },
    { megabyteMonths: 135_986, shown: '135.99 GB-months' },
    { megabyteMonths: 1_065_183, shown: '1.07 TB-months' },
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
