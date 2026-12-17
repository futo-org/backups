import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import JoinPage from './page.test.svelte';

const { joinTestingGroup, invalidateAll } = vi.hoisted(() => ({
  joinTestingGroup: vi.fn(),
  invalidateAll: vi.fn(),
}));

vi.mock('@futo-org/backups-api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@futo-org/backups-api-client')>()),
  joinTestingGroup,
}));

vi.mock('$app/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$app/navigation')>()),
  invalidateAll,
}));

const user = { email: 'ada@example.com' };

const data = (invite: { name: string; description: string | null } | null) =>
  ({ token: 'token', invite, user }) as never;

describe('testing group join page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    joinTestingGroup.mockResolvedValue({ alreadyMember: false });
    invalidateAll.mockResolvedValue(undefined);
  });

  it('reloads the account so the newly granted features show up', async () => {
    await render(JoinPage, {
      data: data({ name: 'Early adopters', description: null }),
    });

    await page.getByRole('button', { name: 'Join the group' }).click();

    await expect
      .element(page.getByText(/You joined Early adopters/))
      .toBeInTheDocument();
    expect(joinTestingGroup).toHaveBeenCalledWith({ token: 'token' });
    expect(invalidateAll).toHaveBeenCalledOnce();
  });

  it('keeps the confirmation when joining used up the last invite', async () => {
    const screen = await render(JoinPage, {
      data: data({ name: 'Early adopters', description: null }),
    });

    await page.getByRole('button', { name: 'Join the group' }).click();
    await screen.rerender({ data: data(null) });

    await expect
      .element(page.getByText(/You joined Early adopters/))
      .toBeInTheDocument();
  });
});
