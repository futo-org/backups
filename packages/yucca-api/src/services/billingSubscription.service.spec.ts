import { jest } from '@jest/globals';
import { PAID_AT_BACKFILL_LIMIT } from 'src/constants.js';
import { BillingProviderName } from 'src/schema/enum.js';
import { BillingSubscriptionService } from 'src/services/billingSubscription.service.js';
import { newLoggerRepositoryMock } from '../../test/mocks.js';

describe(BillingSubscriptionService.name, () => {
  describe('backfillPaidAt', () => {
    let getPaidStatementsMissingPaidAt: jest.Mock<(...args: never[]) => Promise<{ providerInvoiceId: string }[]>>;
    let logger: ReturnType<typeof newLoggerRepositoryMock>;
    let markPaidAtChecked: jest.Mock<(...args: never[]) => Promise<void>>;
    let sut: BillingSubscriptionService;
    let syncStatement: jest.SpiedFunction<BillingSubscriptionService['syncStatement']>;

    beforeEach(() => {
      getPaidStatementsMissingPaidAt = jest.fn<(...args: never[]) => Promise<{ providerInvoiceId: string }[]>>();
      logger = newLoggerRepositoryMock();
      markPaidAtChecked = jest.fn<(...args: never[]) => Promise<void>>().mockResolvedValue(undefined);
      sut = new BillingSubscriptionService(
        {} as never,
        {} as never,
        { getPaidStatementsMissingPaidAt, markPaidAtChecked } as never,
        { name: BillingProviderName.Stripe } as never,
        {} as never,
        {} as never,
        logger as never,
      );
      syncStatement = jest.spyOn(sut, 'syncStatement').mockResolvedValue(undefined);
    });

    it('re-syncs a bounded batch of paid statements without a payment time from the provider', async () => {
      getPaidStatementsMissingPaidAt.mockResolvedValue([{ providerInvoiceId: 'in_1' }, { providerInvoiceId: 'in_2' }]);

      await sut.backfillPaidAt();

      expect(getPaidStatementsMissingPaidAt).toHaveBeenCalledWith(BillingProviderName.Stripe, PAID_AT_BACKFILL_LIMIT);
      expect(syncStatement.mock.calls).toEqual([['in_1'], ['in_2']]);
    });

    it('takes a smaller batch when asked to', async () => {
      getPaidStatementsMissingPaidAt.mockResolvedValue([]);

      await sut.backfillPaidAt(2);

      expect(getPaidStatementsMissingPaidAt).toHaveBeenCalledWith(BillingProviderName.Stripe, 2);
    });

    it('marks every attempted statement as checked so later runs move on to others first', async () => {
      getPaidStatementsMissingPaidAt.mockResolvedValue([
        { providerInvoiceId: 'in_1' },
        { providerInvoiceId: 'in_2' },
        { providerInvoiceId: 'in_3' },
      ]);
      syncStatement.mockRejectedValueOnce(new Error('provider unavailable'));

      await sut.backfillPaidAt();

      expect(markPaidAtChecked.mock.calls).toEqual([
        [BillingProviderName.Stripe, 'in_1'],
        [BillingProviderName.Stripe, 'in_2'],
        [BillingProviderName.Stripe, 'in_3'],
      ]);
    });

    it('does nothing when every paid statement has a payment time', async () => {
      getPaidStatementsMissingPaidAt.mockResolvedValue([]);

      await sut.backfillPaidAt();

      expect(syncStatement).not.toHaveBeenCalled();
      expect(markPaidAtChecked).not.toHaveBeenCalled();
    });

    it('logs a statement that fails to sync and carries on with the rest', async () => {
      getPaidStatementsMissingPaidAt.mockResolvedValue([{ providerInvoiceId: 'in_1' }, { providerInvoiceId: 'in_2' }]);
      syncStatement.mockRejectedValueOnce(new Error('provider unavailable'));

      await sut.backfillPaidAt();

      expect(syncStatement.mock.calls).toEqual([['in_1'], ['in_2']]);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('in_1: provider unavailable'));
    });
  });
});
