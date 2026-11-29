/**
 * Money is an integer number of whole Kenyan shillings. Floats never touch an amount: every
 * division goes through `roundDiv`, and every amount that enters the system passes `isKes`.
 */
export const CURRENCY = 'KES';

/** Largest amount accepted anywhere (KES 10 million): keeps sums far below 2^53. */
export const MAX_KES = 10_000_000;

export const isKes = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= MAX_KES;

export const isPositiveKes = (n: unknown): n is number => isKes(n) && n > 0;

/** Integer division of non-negative `n` by positive `d`, rounding halves up. */
export function roundDiv(n: number, d: number): number {
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || n < 0 || d <= 0) {
    throw new RangeError('roundDiv needs a non-negative integer and a positive integer');
  }
  return Math.floor((2 * n + d) / (2 * d));
}

/**
 * Reads what a person typed as a whole-shilling amount: "8000", "8,000", "KES 8,000", "Ksh 8000".
 * Returns null for anything else (cents, negatives, words), so the form can explain.
 */
export function parseKes(input: string): number | null {
  const cleaned = input
    .trim()
    .replace(/^(kes|ksh|ksh\.|kshs)\s*/i, '')
    .replace(/[,\s]/g, '');
  if (!/^\d{1,9}$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return isKes(n) ? n : null;
}

const grouped = new Intl.NumberFormat('en-KE', { maximumFractionDigits: 0 });

/** "KES 1,250". Negative amounts read "-KES 500". */
export function formatKes(n: number): string {
  const body = `${CURRENCY} ${grouped.format(Math.abs(n))}`;
  return n < 0 ? `-${body}` : body;
}

/** The number alone, for table cells whose column header already says KES. */
export const formatAmount = (n: number): string => grouped.format(n);
