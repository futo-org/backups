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
    let getInvoice: jest.Mock<(id: string) => Promise<{ paidAt: Date | null }>>;
    let setStatementPaidAt: jest.Mock<(...args: never[]) => Promise<void>>;
    let sut: BillingSubscriptionService;
    const paidAt = new Date('2026-12-01T00:00:00Z');

    beforeEach(() => {
      getPaidStatementsMissingPaidAt = jest.fn<(...args: never[]) => Promise<{ providerInvoiceId: string }[]>>();
      logger = newLoggerRepositoryMock();
      markPaidAtChecked = jest.fn<(...args: never[]) => Promise<void>>().mockResolvedValue(undefined);
      getInvoice = jest.fn<(id: string) => Promise<{ paidAt: Date | null }>>().mockResolvedValue({ paidAt });
      setStatementPaidAt = jest.fn<(...args: never[]) => Promise<void>>().mockResolvedValue(undefined);
      sut = new BillingSubscriptionService(
        {} as never,
        {} as never,
        { getPaidStatementsMissingPaidAt, markPaidAtChecked, setStatementPaidAt } as never,
        { name: BillingProviderName.Stripe, getInvoice } as never,
        { withLock: (_lock: unknown, _key: string, callback: () => Promise<unknown>) => callback() } as never,
        {} as never,
        logger as never,
      );
    });

    it('reads a bounded batch of paid invoices without a payment time and stores only their payment time', async () => {
      getPaidStatementsMissingPaidAt.mockResolvedValue([{ providerInvoiceId: 'in_1' }, { providerInvoiceId: 'in_2' }]);

      await sut.backfillPaidAt();

      expect(getPaidStatementsMissingPaidAt).toHaveBeenCalledWith(BillingProviderName.Stripe, PAID_AT_BACKFILL_LIMIT);
      expect(getInvoice.mock.calls).toEqual([['in_1'], ['in_2']]);
      expect(setStatementPaidAt.mock.calls).toEqual([
        [BillingProviderName.Stripe, 'in_1', paidAt],
        [BillingProviderName.Stripe, 'in_2', paidAt],
      ]);
    });

    it('leaves a statement alone when the provider still has no payment time for it', async () => {
      getPaidStatementsMissingPaidAt.mockResolvedValue([{ providerInvoiceId: 'in_1' }]);
      getInvoice.mockResolvedValue({ paidAt: null });

      await sut.backfillPaidAt();

      expect(setStatementPaidAt).not.toHaveBeenCalled();
      expect(markPaidAtChecked).toHaveBeenCalledWith(BillingProviderName.Stripe, 'in_1');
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
      getInvoice.mockRejectedValueOnce(new Error('provider unavailable'));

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

      expect(getInvoice).not.toHaveBeenCalled();
      expect(markPaidAtChecked).not.toHaveBeenCalled();
    });

    it('logs a statement that fails to sync and carries on with the rest', async () => {
      getPaidStatementsMissingPaidAt.mockResolvedValue([{ providerInvoiceId: 'in_1' }, { providerInvoiceId: 'in_2' }]);
      getInvoice.mockRejectedValueOnce(new Error('provider unavailable'));

      await sut.backfillPaidAt();

      expect(getInvoice.mock.calls).toEqual([['in_1'], ['in_2']]);
      expect(setStatementPaidAt.mock.calls).toEqual([[BillingProviderName.Stripe, 'in_2', paidAt]]);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('in_1: provider unavailable'));
    });
  });
});
