import assert from 'node:assert/strict';
import { test } from 'node:test';
import fc from 'fast-check';
import { hmacSha256, sha256 } from '../server/lib/sha256.ts';
import { hmacHex, sha256Hex } from '../server/lib/crypto.ts';

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const enc = new TextEncoder();

test('SHA-256 published vectors', () => {
  assert.equal(
    hex(sha256(enc.encode('abc'))),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  assert.equal(
    hex(sha256(new Uint8Array(0))),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  );
  assert.equal(
    hex(sha256(enc.encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
  );
});

test('HMAC-SHA-256 published vector (RFC 4231 case 2)', () => {
  assert.equal(
    hex(hmacSha256(enc.encode('Jefe'), enc.encode('what do ya want for nothing?'))),
    '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
  );
});

test('the synchronous implementation agrees with Web Crypto on random inputs', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.string({ maxLength: 300 }),
      fc.string({ minLength: 1, maxLength: 150 }),
      async (message, key) => {
        assert.equal(hex(sha256(enc.encode(message))), await sha256Hex(message));
        assert.equal(
          hex(hmacSha256(enc.encode(key), enc.encode(message))),
          await hmacHex(key, message),
        );
      },
    ),
    { numRuns: 200 },
  );
});

test('keys longer than a block are hashed first', async () => {
  const key = 'k'.repeat(200);
  assert.equal(hex(hmacSha256(enc.encode(key), enc.encode('m'))), await hmacHex(key, 'm'));
});
