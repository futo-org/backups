import type { DeviceFlowPollDto, DeviceFlowStartDto } from '$lib/fetch-client';
import { queryClient } from '$lib/query-client';
import {
  createDeviceFlow,
  type DeviceFlow,
} from '$lib/services/deviceFlow.service.svelte';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';

const verificationUri = 'https://idp.test/device';
const authorization: DeviceFlowStartDto = {
  deviceCode: 'device-code',
  userCode: 'user-code',
  verificationUri,
  expiresIn: 60,
  interval: 0,
};

const endpoints = vi.hoisted(() => ({
  authorize: vi.fn<() => Promise<DeviceFlowStartDto>>(),
  token: vi.fn<() => Promise<DeviceFlowPollDto>>(),
}));

vi.mock('$lib/services/session.service', () => ({
  deviceFlowEndpoints: { session: endpoints },
}));

const setup = async () => {
  const poll = Promise.withResolvers<DeviceFlowPollDto>();
  const session = Promise.withResolvers<void>();
  const mocks = {
    close: vi.fn(),
    createSession: vi.fn(() => session.promise),
    onComplete: vi.fn(),
  };

  endpoints.token.mockReturnValue(poll.promise);
  const open = vi
    .spyOn(globalThis, 'open')
    .mockReturnValue({ close: mocks.close } as unknown as Window);

  let sut!: DeviceFlow;
  onTestFinished(
    $effect.root(() => {
      sut = createDeviceFlow('session', mocks);
      return sut.stop;
    }),
  );

  sut.start();
  await vi.waitFor(() =>
    expect(sut.state.verificationUri).toBe(verificationUri),
  );

  return { sut, mocks, open, poll, session };
};

describe('device flow sign-in tab', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    endpoints.authorize.mockResolvedValue(authorization);
  });

  afterEach(() => {
    queryClient.clear();
    vi.restoreAllMocks();
  });

  it('opens a fresh tab', async () => {
    const { sut, open } = await setup();

    sut.open();

    expect(open).toHaveBeenCalledExactlyOnceWith(verificationUri, '_blank');
  });

  it('closes the sign-in tab after creating the session', async () => {
    const { sut, mocks, poll, session } = await setup();
    sut.open();

    poll.resolve({ status: 'SUCCESS', accessToken: 'session-token' });

    await vi.waitFor(() =>
      expect(mocks.createSession).toHaveBeenCalledExactlyOnceWith(
        'session-token',
      ),
    );
    expect(mocks.close).not.toHaveBeenCalled();
    session.resolve();

    await vi.waitFor(() => expect(mocks.onComplete).toHaveBeenCalledOnce());
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(mocks.close).toHaveBeenCalledBefore(mocks.onComplete);
  });

  it('clears the previous sign-in tab and URL on retry', async () => {
    const { sut, mocks, open } = await setup();
    sut.open();

    sut.start();
    sut.open();

    expect(mocks.close).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledOnce();
  });

  it('lets the user try opening the tab again if the browser blocks it', async () => {
    const { sut, open } = await setup();
    open.mockReturnValue(null);

    sut.open();

    expect(sut.state.opened).toBe(false);
  });

  it('leaves a new attempt open if the previous session resolves late', async () => {
    const { sut, mocks, open, poll, session } = await setup();
    sut.open();
    poll.resolve({ status: 'SUCCESS', accessToken: 'session-token' });
    await vi.waitFor(() => expect(mocks.createSession).toHaveBeenCalledOnce());

    const closeNewTab = vi.fn();
    open.mockReturnValue({ close: closeNewTab } as unknown as Window);
    const nextVerificationUri = verificationUri + '?retry';
    endpoints.authorize.mockResolvedValueOnce({
      ...authorization,
      deviceCode: 'new-device-code',
      verificationUri: nextVerificationUri,
    });
    endpoints.token.mockReturnValue(
      Promise.withResolvers<DeviceFlowPollDto>().promise,
    );
    sut.start();
    await vi.waitFor(() =>
      expect(sut.state.verificationUri).toBe(nextVerificationUri),
    );
    sut.open();
    session.resolve();
    await session.promise;

    expect(closeNewTab).not.toHaveBeenCalled();
    expect(mocks.onComplete).not.toHaveBeenCalled();
  });
});
