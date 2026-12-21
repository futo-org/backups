import { jest } from '@jest/globals';
import { NotFoundException } from '@nestjs/common';

jest.unstable_mockModule('@futo-org/backups-api-client', () => import('../../test/mocks/yucca-api-client.js'));

const { createBillingSubscription, getBilling, getBillingPricing, startBillingCheckout } =
  await import('@futo-org/backups-api-client');
const { YuccaBackend } = await import('../backends/yucca.backend.js');
const { BackendType } = await import('../enum.js');
const { BillingService } = await import('./billing.service.js');
const { LoggingRepository } = await import('../repositories/logging.repository.js');
const { CloudSignedOutError } = await import('../utils/errors.js');
const { yuccaWellKnown } = await import('../wellKnown.js');

const cloudConfiguration = { type: BackendType.Yucca, url: 'https://backups.test', accessToken: 'token' } as const;

const makeService = (backend?: unknown) =>
  new BillingService({
    getBackend: jest.fn(() => Promise.resolve(backend && { id: 'cloud', backend })),
  } as never);

const upstreamError = (status: number, data: unknown) => Object.assign(new Error(`Error: ${status}`), { status, data });

describe(BillingService.name, () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.mocked(getBilling).mockReset();
    jest.mocked(getBillingPricing).mockReset();
    jest.mocked(startBillingCheckout).mockReset();
    jest.mocked(createBillingSubscription).mockReset();
  });

  describe('getBilling', () => {
    it('answers with the billing of the connected FUTO Backups account', async () => {
      const billing = { status: 'active', statements: [] };
      jest.mocked(getBilling).mockResolvedValue(billing as never);

      await expect(makeService(new YuccaBackend(cloudConfiguration)).getBilling()).resolves.toEqual(billing);
    });

    it('answers with not found without a FUTO Backups account', async () => {
      await expect(makeService().getBilling()).rejects.toThrow(NotFoundException);
      expect(getBilling).not.toHaveBeenCalled();
    });

    it('answers with a typed signed-out error once FUTO Backups rejects the session', async () => {
      jest.spyOn(LoggingRepository.prototype, 'warn').mockImplementation(() => {});
      jest.mocked(getBilling).mockRejectedValue(Object.assign(new Error('Error: 401'), { status: 401 }));
      const service = makeService(new YuccaBackend({ ...cloudConfiguration, accessToken: 'revoked-billing' }));

      await expect(service.getBilling()).rejects.toThrow(CloudSignedOutError);
    });
  });

  describe('getPricing', () => {
    const pricing = {
      pricePerTerabyteMonth: '650',
      currency: 'usd',
      minimumMegabyteMonths: 0,
      minimumMegabyteMonthsCharge: null,
      startsAt: '2027-01-15T00:00:00.000Z',
    };

    it('reads the price from the connected FUTO Backups account', async () => {
      jest.mocked(getBillingPricing).mockResolvedValue(pricing);

      await expect(makeService(new YuccaBackend(cloudConfiguration)).getPricing()).resolves.toEqual({
        ...pricing,
        webUrl: 'https://backups.test',
      });
      expect(getBillingPricing).toHaveBeenCalledWith({ baseUrl: 'https://backups.test' });
    });

    it('reads the price from the default FUTO Backups without an account', async () => {
      jest.spyOn(yuccaWellKnown, 'getBaseUrl').mockResolvedValue('https://backups.futo.cloud');
      jest.mocked(getBillingPricing).mockResolvedValue(pricing);

      await expect(makeService().getPricing()).resolves.toEqual({ ...pricing, webUrl: 'https://backups.futo.cloud' });
      expect(getBillingPricing).toHaveBeenCalledWith({ baseUrl: 'https://backups.futo.cloud' });
    });
  });

  describe('startCheckout', () => {
    it('starts a checkout from the chosen country on the connected FUTO Backups account', async () => {
      const checkout = {
        url: null,
        payment: {
          publishableKey: 'pk_test',
          customerSessionClientSecret: 'cuss_test',
          ipConfirmationUrl: 'https://backups.test/api/billing/ip-confirmation?token=test',
        },
      };
      jest.mocked(startBillingCheckout).mockResolvedValue(checkout);

      await expect(makeService(new YuccaBackend(cloudConfiguration)).startCheckout({ country: 'GB' })).resolves.toEqual(
        checkout,
      );
      expect(startBillingCheckout).toHaveBeenCalledWith({ country: 'GB' }, expect.anything());
    });

    it('answers with not found without a FUTO Backups account', async () => {
      await expect(makeService().startCheckout({ country: 'GB' })).rejects.toThrow(NotFoundException);
    });
  });

  describe('upstream errors', () => {
    it('passes a declined card on with its status and message', async () => {
      jest
        .mocked(createBillingSubscription)
        .mockRejectedValue(upstreamError(422, { message: 'Your card was declined.' }));
      const service = makeService(new YuccaBackend(cloudConfiguration));

      const failure = service.createSubscription({ country: 'GB', confirmationToken: 'ctoken_test' });

      await expect(failure).rejects.toMatchObject({ message: 'Your card was declined.', status: 422 });
    });

    it('passes a checkout conflict on with its status and message', async () => {
      jest
        .mocked(startBillingCheckout)
        .mockRejectedValue(upstreamError(409, { message: 'You already have a subscription.' }));
      const service = makeService(new YuccaBackend(cloudConfiguration));

      const failure = service.startCheckout({ country: 'GB' });

      await expect(failure).rejects.toMatchObject({ message: 'You already have a subscription.', status: 409 });
    });

    it('keeps the details of an upstream server error to itself', async () => {
      const error = upstreamError(500, { message: 'database password is wrong' });
      jest.mocked(startBillingCheckout).mockRejectedValue(error);
      const service = makeService(new YuccaBackend(cloudConfiguration));

      await expect(service.startCheckout({ country: 'GB' })).rejects.toBe(error);
    });
  });
});
