import { jest } from '@jest/globals';
import { env } from 'src/env.js';
import { Messages } from 'src/messages.js';
import { TesterRoleService } from 'src/services/testerRole.service.js';
import { Mocks, newMocks } from '../../test/mocks.js';

const sentContent = (mocks: Mocks) => (mocks.discord.sendMessage.mock.calls[0][1] as { content: string }).content;

describe(TesterRoleService.name, () => {
  let sut: TesterRoleService;
  let mocks: Mocks;

  const pending = (grants: string[], welcomes: string[] = []) =>
    mocks.api.listPendingTesters.mockResolvedValue({ grants, welcomes });

  beforeEach(() => {
    mocks = newMocks();
    sut = new TesterRoleService(mocks.logger as never, mocks.discord as never, mocks.api as never);
    env.INTERNAL_SECRET = 'internal-test-secret';
    env.DISCORD_TESTER_ROLE_ID = 'tester-role';
    env.DISCORD_TESTER_CHANNEL_ID = 'tester-channel';
    mocks.discord.sendMessage.mockResolvedValue({ id: 'message-1' } as never);
  });

  it('does nothing without a tester role', async () => {
    env.DISCORD_TESTER_ROLE_ID = '';

    await sut.syncTesters();

    expect(mocks.api.listPendingTesters).not.toHaveBeenCalled();
  });

  it('grants the role, records that a welcome is owed, then welcomes the tester', async () => {
    pending(['111']);

    await sut.syncTesters();

    expect(mocks.discord.grantRoleToMember).toHaveBeenCalledWith('111', 'tester-role');
    expect(mocks.api.markTesterRoleGranted).toHaveBeenCalledWith('111', true);
    expect(mocks.discord.sendMessage).toHaveBeenCalledWith('tester-channel', {
      content: expect.any(String),
      allowedMentions: { users: ['111'], parse: [] },
    });
    expect(Messages.testerWelcomes.map((welcome) => welcome('<@111>'))).toContain(sentContent(mocks));
    expect(mocks.api.markTesterWelcomed).toHaveBeenCalledWith('111');
  });

  it('welcomes several new testers in one message', async () => {
    pending(['111', '222', '333']);

    await sut.syncTesters();

    expect(mocks.discord.sendMessage).toHaveBeenCalledTimes(1);
    expect(mocks.discord.sendMessage).toHaveBeenCalledWith('tester-channel', {
      content: expect.any(String),
      allowedMentions: { users: ['111', '222', '333'], parse: [] },
    });
    expect(Messages.testerGroupWelcomes.map((welcome) => welcome('<@111>, <@222>, and <@333>'))).toContain(
      sentContent(mocks),
    );
  });

  it('records a member who already had the role without welcoming them', async () => {
    pending(['111']);
    mocks.discord.grantRoleToMember.mockResolvedValue('already-granted');

    await sut.syncTesters();

    expect(mocks.api.markTesterRoleGranted).toHaveBeenCalledWith('111', false);
    expect(mocks.discord.sendMessage).not.toHaveBeenCalled();
    expect(mocks.api.markTesterWelcomed).not.toHaveBeenCalled();
  });

  it('retries a tester who is not in the guild an hour later', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(0);
    pending(['111']);
    mocks.discord.grantRoleToMember.mockResolvedValue('not-member');

    try {
      await sut.syncTesters();
      now.mockReturnValue(60 * 60 * 1000 - 1);
      await sut.syncTesters();
      expect(mocks.discord.grantRoleToMember).toHaveBeenCalledTimes(1);

      now.mockReturnValue(60 * 60 * 1000);
      await sut.syncTesters();
      expect(mocks.discord.grantRoleToMember).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
    expect(mocks.api.markTesterRoleGranted).not.toHaveBeenCalled();
    expect(mocks.discord.sendMessage).not.toHaveBeenCalled();
  });

  it('leaves a failed welcome owed so a later sync can send it', async () => {
    pending(['111']);
    mocks.discord.sendMessage.mockRejectedValueOnce(new Error('Service Unavailable'));

    await sut.syncTesters();

    expect(mocks.api.markTesterRoleGranted).toHaveBeenCalledWith('111', true);
    expect(mocks.api.markTesterWelcomed).not.toHaveBeenCalled();
  });

  it('sends a welcome owed from before a restart', async () => {
    pending([], ['111']);

    await sut.syncTesters();

    expect(mocks.discord.grantRoleToMember).not.toHaveBeenCalled();
    expect(mocks.discord.sendMessage).toHaveBeenCalledWith('tester-channel', {
      content: expect.any(String),
      allowedMentions: { users: ['111'], parse: [] },
    });
    expect(mocks.api.markTesterWelcomed).toHaveBeenCalledWith('111');
  });

  it('still welcomes a new tester when recording the grant fails', async () => {
    pending(['111']);
    mocks.api.markTesterRoleGranted.mockRejectedValue(new Error('Bad Gateway'));

    await sut.syncTesters();

    expect(mocks.discord.sendMessage).toHaveBeenCalledTimes(1);
    expect(mocks.logger.warn).toHaveBeenCalled();
  });

  it('leaves the tester pending when granting fails', async () => {
    pending(['111']);
    mocks.discord.grantRoleToMember.mockRejectedValue(new Error('Missing Permissions'));

    await sut.syncTesters();

    expect(mocks.api.markTesterRoleGranted).not.toHaveBeenCalled();
    expect(mocks.logger.warn).toHaveBeenCalled();
  });

  it('does nothing when the pending list is unavailable', async () => {
    mocks.api.listPendingTesters.mockRejectedValue(new Error('Bad Gateway'));

    await sut.syncTesters();

    expect(mocks.discord.grantRoleToMember).not.toHaveBeenCalled();
    expect(mocks.logger.warn).toHaveBeenCalled();
  });

  it('records the welcome without posting when the tester channel is not configured', async () => {
    env.DISCORD_TESTER_CHANNEL_ID = '';
    pending(['111']);

    await sut.syncTesters();

    expect(mocks.discord.sendMessage).not.toHaveBeenCalled();
    expect(mocks.api.markTesterWelcomed).toHaveBeenCalledWith('111');
  });
});
