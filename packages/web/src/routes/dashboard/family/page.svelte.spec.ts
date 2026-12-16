import type { FamilyResponseDto } from '@futo-org/backups-api-client';
import { modalManager } from '@immich/ui';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import FamilyPage from './page.test.svelte';

const member = (userId: string, isOwner: boolean) => ({
  userId,
  name: userId,
  email: `${userId}@example.com`,
  joinedAt: '2026-12-01T00:00:00.000Z',
  isOwner,
  billableBytes: null,
});

const data = (isOwner: boolean, required: boolean) => ({
  user: null,
  showFamily: true,
  showBilling: true,
  required,
  rejoinWaitDays: 30,
  family: {
    id: 'family',
    isOwner,
    canInvite: false,
    members: [member('ada', true), member('grace', false)],
    invites: [],
    totalBillableBytes: null,
  } satisfies FamilyResponseDto,
});

const promptShown = () =>
  vi.mocked(modalManager.showDialog).mock.calls[0][0]?.prompt;

describe('family page', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    // @immich/ui >= 0.91 mistypes showDialog as Promise<never>; it resolves to a boolean
    vi.spyOn(modalManager, 'showDialog').mockResolvedValue(false as never);
  });

  it('warns before leaving about the wait, and about needing a subscription to keep backing up', async () => {
    await render(FamilyPage, { data: data(false, true) });

    await page.getByRole('button', { name: 'Leave family' }).click();

    expect(promptShown()).toMatch(/cannot join a family again for 30 days/);
    expect(promptShown()).toMatch(/until you subscribe/);
  });

  it('does not mention a subscription while billing is optional', async () => {
    await render(FamilyPage, { data: data(false, false) });

    await page.getByRole('button', { name: 'Leave family' }).click();

    expect(promptShown()).toMatch(/cannot join a family again for 30 days/);
    expect(promptShown()).not.toMatch(/until you subscribe/);
  });

  it('warns the owner what removing someone means for them', async () => {
    await render(FamilyPage, { data: data(true, true) });

    await page.getByRole('button', { name: 'Options for grace' }).click();
    await page.getByRole('menuitem', { name: 'Remove from family' }).click();

    expect(promptShown()).toMatch(/cannot join a family again for 30 days/);
    expect(promptShown()).toMatch(/until they subscribe/);
  });
});
