import { nextUploadRetry } from './backupResume.js';

it('uses bounded delays after transport failures', () => {
  const errors = ['upload failed: connection reset by peer'];
  expect([0, 1, 2, 3, 4].map((attempt) => Date.parse(nextUploadRetry(errors, attempt, 0)!) / 60_000)).toEqual([
    2, 5, 10, 15, 20,
  ]);
  expect(nextUploadRetry(errors, 5, 0)).toBeUndefined();
  for (const reason of ['permission denied', 'quota exceeded', '401', 'invalid certificate', '403']) {
    expect(nextUploadRetry([...errors, reason], 0, 0)).toBeUndefined();
  }
});
