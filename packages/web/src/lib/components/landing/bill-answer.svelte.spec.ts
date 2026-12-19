import { describe, expect, it } from 'vitest';
import { billAnswer } from './bill-answer';
import type { PublicPrice } from './pricing';

const t = (strings: TemplateStringsArray, ...values: (string | number)[]) =>
  strings.reduce(
    (text, part, index) => text + String(values[index - 1]) + part,
  );

const price: PublicPrice = {
  pricePerTerabyteMonth: '650',
  currency: 'usd',
  includedMegabytes: 500_000,
  includedCharge: 300,
  startsAt: null,
};

describe('billAnswer', () => {
  it('gives the base price, what it covers and a worked example', () => {
    const answer = billAnswer(t, price);

    expect(answer).toMatch(/\$3 each month/);
    expect(answer).toMatch(/500 GB/);
    expect(answer).toMatch(/\$6\.50/);
    expect(answer).toMatch(/1\.2 TB costs \D*7\.55 a month/);
  });

  it('prices the included storage at the TB rate without a fixed charge', () => {
    expect(billAnswer(t, { ...price, includedCharge: null })).toMatch(
      /\$3\.25 each month/,
    );
  });

  it('leaves out the included storage when there is none', () => {
    const answer = billAnswer(t, {
      ...price,
      includedMegabytes: 0,
      includedCharge: null,
    });

    expect(answer).toMatch(/\$6\.50 for each TB you store/);
    expect(answer).toMatch(/1\.2 TB costs \D*7\.80 a month/);
  });

  it('falls back to a general answer without a price', () => {
    expect(billAnswer(t, null)).toMatch(/You pay for the storage you use/);
  });
});
