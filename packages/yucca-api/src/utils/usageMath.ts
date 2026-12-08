export const PRICE_UNIT = 'TB-month';
const MB_PER_TB = 1024 * 1024;
const STRIPE_DECIMAL_PLACES = 12;

export const toTerabyteMonths = (megabyteMonths: number) => (megabyteMonths / MB_PER_TB).toFixed(STRIPE_DECIMAL_PLACES);

export const toMegabyteMonths = (terabyteMonths: unknown) => Math.round(Number(String(terabyteMonths)) * MB_PER_TB);

export const pricePerMegabyteMonth = (pricePerTerabyteMonth: number) => String(pricePerTerabyteMonth / MB_PER_TB);
