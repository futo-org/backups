import { LETTERS, REGION_GROUPINGS } from 'src/constants.js';
const regionNames = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });

export const currentRegionCode = (code: string) => new Intl.Locale(`und-${code}`).region ?? code.toUpperCase();

export const isCheckoutCountry = (code: string) => !REGION_GROUPINGS.has(code) && regionNames.of(code) !== undefined;

export const CHECKOUT_COUNTRIES = LETTERS.flatMap((first) => LETTERS.map((second) => first + second)).filter(
  (code) => currentRegionCode(code) === code && isCheckoutCountry(code),
);

export const countryName = (code: string) => regionNames.of(code) ?? code;
