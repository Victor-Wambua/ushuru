/**
 * Hashing and randomness through the Web Crypto API, which Node and every browser provide, so the
 * same code runs in tests, a Node server and the browser demo with no shim.
 */
const enc = new TextEncoder();

const hex = (b: ArrayBuffer | Uint8Array): string =>
  Array.from(b instanceof Uint8Array ? b : new Uint8Array(b), (x) =>
    x.toString(16).padStart(2, '0'),
  ).join('');

export async function sha256Hex(text: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

export async function hmacHex(key: string, message: string): Promise<string> {
  const k = await crypto.subtle.importKey(
    'raw',
    enc.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(message)));
}

export function randomHex(bytes: number): string {
  return hex(crypto.getRandomValues(new Uint8Array(bytes)));
}

export function randomToken(bytes = 32): string {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...raw))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** Compare two strings in time that does not depend on where they first differ. */
export function safeEqual(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/** Cost used for new PIN hashes (OWASP guidance for PBKDF2-HMAC-SHA256 is 600,000). Measured in docs/THREATS.md; tests pass a small value. */
export const DEFAULT_PBKDF2_ITERATIONS = 600_000;

/**
 * `pbkdf2-sha256$iterations$salt$hash`. The parameters travel with the hash, so the cost can be
 * raised later and old hashes still verify.
 */
export async function hashSecret(
  secret: string,
  iterations = DEFAULT_PBKDF2_ITERATIONS,
): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2-sha256$${iterations}$${hex(salt)}$${await derive(secret, salt, iterations)}`;
}

async function derive(secret: string, salt: Uint8Array, iterations: number): Promise<string> {
  const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations },
    base,
    256,
  );
  return hex(bits);
}

export async function verifySecret(secret: string, stored: string): Promise<boolean> {
  const [scheme, iter, saltHex, hashHex] = stored.split('$');
  if (scheme !== 'pbkdf2-sha256' || !iter || !saltHex || !hashHex) return false;
  const iterations = Number(iter);
  if (!Number.isSafeInteger(iterations) || iterations < 1 || iterations > 5_000_000) return false;
  const salt = Uint8Array.from(saltHex.match(/../g) ?? [], (h) => parseInt(h, 16));
  return safeEqual(await derive(secret, salt, iterations), hashHex);
}

const hexBytes = (h: string): Uint8Array =>
  Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));

/** A purpose-bound key from the one secret, so a leak of one use does not hand over the others. */
export async function deriveHex(secret: string, purpose: string): Promise<string> {
  if (secret.length < 16) throw new Error('The server secret is missing or too short');
  return hmacHex(secret, `ushuru:${purpose}`);
}

/** AES-256-GCM with a fresh random nonce. Output is `nonce.ciphertext`, both hex. */
export async function encryptText(keyHex: string, plain: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    hexBytes(keyHex) as BufferSource,
    'AES-GCM',
    false,
    ['encrypt'],
  );
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const body = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce },
    key,
    enc.encode(plain) as BufferSource,
  );
  return `${hex(nonce)}.${hex(body)}`;
}

export async function decryptText(keyHex: string, stored: string): Promise<string | null> {
  const [n, c] = stored.split('.');
  if (!n || !c) return null;
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      hexBytes(keyHex) as BufferSource,
      'AES-GCM',
      false,
      ['decrypt'],
    );
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: hexBytes(n) as BufferSource },
      key,
      hexBytes(c) as BufferSource,
    );
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}
