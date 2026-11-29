/** Kenyan mobile numbers: 07XX, 01XX, +2547XX, 2541XX. Normal form is 254 followed by nine digits. */
export function normalisePhone(input: string): string | null {
  const digits = input.replace(/[\s()-]/g, '');
  let rest: string;
  if (/^\+254\d{9}$/.test(digits)) rest = digits.slice(4);
  else if (/^254\d{9}$/.test(digits)) rest = digits.slice(3);
  else if (/^0\d{9}$/.test(digits)) rest = digits.slice(1);
  else return null;
  return /^[71]/.test(rest) ? `254${rest}` : null;
}

/** 254712345678 -> 2547****678: enough for a person to recognise their own number, no more. */
export function maskPhone(normalised: string): string {
  return `${normalised.slice(0, 4)}****${normalised.slice(-3)}`;
}
