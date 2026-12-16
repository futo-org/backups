import { jest } from '@jest/globals';
import { NotFoundException } from '@nestjs/common';

jest.unstable_mockModule('@futo-org/backups-api-client', () => import('../../test/mocks/yucca-api-client.js'));

const { getBilling, startBillingCheckout } = await import('@futo-org/backups-api-client');
const { YuccaBackend } = await import('../backends/yucca.backend.js');
const { BackendType } = await import('../enum.js');
const { BillingService } = await import('./billing.service.js');
const { LoggingRepository } = await import('../repositories/logging.repository.js');
const { CloudSignedOutError } = await import('../utils/errors.js');

const cloudConfiguration = { type: BackendType.Yucca, url: 'https://backups.test', accessToken: 'token' } as const;

const makeService = (backend?: unknown) =>
  new BillingService({
    getBackend: jest.fn(() => Promise.resolve(backend && { id: 'cloud', backend })),
  } as never);

describe(BillingService.name, () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.mocked(getBilling).mockReset();
    jest.mocked(startBillingCheckout).mockReset();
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
});
