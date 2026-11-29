/**
 * A receipt code reads `SKU-000123-7QH4K9XD`: the market series, the receipt number, and eight characters of a
 * keyed hash (40 bits). The number lets a lookup find the receipt; the hash is what cannot be guessed or forged
 * without the key, which only the server holds. The alphabet leaves out I, L, O and U so a code read aloud or off
 * a crumpled slip is hard to mistype, and a typed O or I is read as 0 or 1.
 */
export const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const MAC_LENGTH = 8;

export interface ParsedCode {
  series: string;
  no: number;
  mac: string;
}

export function macFromBytes(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5 && out.length < MAC_LENGTH) {
      out += CODE_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  return out.slice(0, MAC_LENGTH);
}

export const formatNumber = (no: number): string => String(no).padStart(6, '0');

export const formatCode = (series: string, no: number, mac: string): string =>
  `${series}-${formatNumber(no)}-${mac}`;

/** Reads what a person typed or scanned. Returns null for anything that cannot be a code. */
export function parseCode(input: string): ParsedCode | null {
  const cleaned = input
    .trim()
    .toUpperCase()
    .replace(/[\s_]/g, '')
    .replace(/–|—/g, '-');
  const m = /^((?:T-)?[A-Z]{3})-?(\d{1,9})-?([0-9A-Z]{8})$/.exec(cleaned);
  if (!m) return null;
  const mac = (m[3] as string).replace(/O/g, '0').replace(/[IL]/g, '1');
  if (![...mac].every((c) => CODE_ALPHABET.includes(c))) return null;
  const no = Number(m[2]);
  if (!Number.isSafeInteger(no) || no < 1) return null;
  return { series: m[1] as string, no, mac };
}
