import assert from 'node:assert/strict';
import { test } from 'node:test';
import fc from 'fast-check';
import jsQR from 'jsqr';
import { formatCode, macFromBytes, parseCode } from '../shared/receiptCode.ts';
import { qrMatrix, qrPath, qrPixels } from '../shared/qr.ts';
import { recordFee } from '../server/domain/charge.ts';
import { receiptById, verifyCode } from '../server/domain/receipts.ts';
import { refundReceipt } from '../server/domain/exceptions.ts';
import { run, scalar } from '../server/db/core.ts';
import { makeWorld, ref } from './helpers.ts';

const pay = (
  w: Awaited<ReturnType<typeof makeWorld>>,
  stall: string,
  kind: 'day' | 'week' | 'month' = 'day',
) => {
  const r = recordFee(w.collector, {
    stallId: w.stalls[stall] as number,
    kind,
    channel: 'cash',
    sourceRef: ref(),
    mode: 'live',
    collectorId: w.users.c1,
  });
  if (r.outcome !== 'recorded') throw new Error('not recorded');
  return r;
};

test('a code is series, number and an eight-character signature, and typed variants are read back', () => {
  assert.equal(formatCode('SKU', 123, 'ABCD2345'), 'SKU-000123-ABCD2345');
  assert.deepEqual(parseCode('sku-000123-abcd2345'), { series: 'SKU', no: 123, mac: 'ABCD2345' });
  assert.deepEqual(parseCode(' SKU 000123 ABCD2345 '), { series: 'SKU', no: 123, mac: 'ABCD2345' });
  assert.deepEqual(parseCode('SKU123ABCD2345'), { series: 'SKU', no: 123, mac: 'ABCD2345' });
  assert.deepEqual(parseCode('T-SKU-000009-ABCD2345'), { series: 'T-SKU', no: 9, mac: 'ABCD2345' });
  assert.equal(parseCode('SKU-000123-ABCDO0I1')?.mac, 'ABCD0011', 'O reads as 0, I as 1');
  for (const bad of [
    '',
    'hello',
    'SKU-000123',
    'SKU-0-ABCD2345',
    'SKU-000123-ABCD234U',
    'SK-000123-ABCD2345',
    'SKU-000123-ABCD23456',
  ])
    assert.equal(parseCode(bad), null, bad);
});

test('property: format then parse returns the same parts', () => {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'.split('');
  fc.assert(
    fc.property(
      fc.stringMatching(/^[A-Z]{3}$/),
      fc.integer({ min: 1, max: 999_999 }),
      fc.array(fc.constantFrom(...alphabet), { minLength: 8, maxLength: 8 }).map((a) => a.join('')),
      (series, no, mac) => {
        assert.deepEqual(parseCode(formatCode(series, no, mac)), { series, no, mac });
      },
    ),
  );
});

test('the signature is forty bits taken from the first five bytes', () => {
  assert.equal(macFromBytes(new Uint8Array([0, 0, 0, 0, 0])), '00000000');
  assert.equal(macFromBytes(new Uint8Array([255, 255, 255, 255, 255])), 'ZZZZZZZZ');
});

test('verification: a genuine code shows the stall, market, days and amount, and no person', async () => {
  const w = await makeWorld();
  const r = pay(w, 'A3', 'week');
  const v = verifyCode(w.db, w.keys, r.code);
  assert.ok(v.valid);
  if (!v.valid) return;
  assert.equal(v.status, 'valid');
  assert.equal(v.stallNo, 'A3');
  assert.equal(v.market, 'Soko Kuu');
  assert.equal(v.amountKes, 500);
  assert.equal(v.coversFrom, '2026-03-02');
  assert.equal(v.coversTo, '2026-03-07');
  assert.equal(v.channel, 'cash');
  assert.ok(
    !/Trader|0700|2547|Collector|collector/.test(JSON.stringify(v)),
    'no name, phone or collector in the public answer',
  );
  assert.deepEqual(Object.keys(v).sort(), [
    'amountKes',
    'channel',
    'code',
    'correctsReceiptNo',
    'coversFrom',
    'coversTo',
    'issuedAt',
    'kind',
    'kindLabel',
    'market',
    'marketCode',
    'movedToReceiptNo',
    'receiptNo',
    'section',
    'stallNo',
    'stallType',
    'status',
    'valid',
  ]);
});

test('verification: a forged, altered or unknown code is "not found", in the same words, so numbers cannot be probed', async () => {
  const w = await makeWorld();
  const r = pay(w, 'A1');
  const genuine = parseCode(r.code);
  assert.ok(genuine);
  const wrongMac = formatCode(
    genuine.series,
    genuine.no,
    genuine.mac === '00000000' ? '00000001' : '00000000',
  );
  for (const code of [
    wrongMac,
    formatCode('SKU', 999, genuine.mac),
    formatCode('DRB', genuine.no, genuine.mac),
    'nonsense',
    '',
  ])
    assert.deepEqual(verifyCode(w.db, w.keys, code), { valid: false });
  assert.ok(verifyCode(w.db, w.keys, r.code.toLowerCase()).valid, 'case does not matter');
});

test('verification: a code made with another key does not verify', async () => {
  const w = await makeWorld();
  const r = pay(w, 'A1');
  assert.deepEqual(verifyCode(w.db, { ...w.keys, receiptMac: 'f'.repeat(64) }, r.code), {
    valid: false,
  });
});

test('verification: a receipt that was altered in the database no longer verifies', async () => {
  const w = await makeWorld();
  const r = pay(w, 'A1');
  // Bypass the append-only trigger the way a person with file access could, to prove the signature catches it.
  run(w.db, 'DROP TRIGGER receipts_no_update');
  run(w.db, 'UPDATE receipts SET amount_kes = 5000 WHERE id = ?', r.receiptId);
  assert.deepEqual(verifyCode(w.db, w.keys, r.code), { valid: false });
});

test('a refunded receipt still verifies, and says it was refunded', async () => {
  const w = await makeWorld();
  const r = pay(w, 'A1');
  refundReceipt(w.officer, r.receiptId, 'Charged in error', null);
  const v = verifyCode(w.db, w.keys, r.code);
  assert.ok(v.valid && v.status === 'refunded');
  assert.equal(scalar(w.db, 'SELECT COUNT(*) FROM coverage WHERE released_at IS NULL', [], 0), 0);
});

test('a sandbox receipt verifies as a test, not as a fee', async () => {
  const w = await makeWorld();
  const t = recordFee(w.collector, {
    stallId: w.stalls['A1'] as number,
    kind: 'day',
    channel: 'prompt',
    mode: 'taken',
    amountKes: 1,
    isTest: true,
    sourceRef: ref(),
    mpesaReceipt: 'SBX1',
  });
  assert.ok(t.outcome === 'recorded');
  if (t.outcome !== 'recorded') return;
  const v = verifyCode(w.db, w.keys, t.code);
  assert.ok(v.valid && v.status === 'sandbox_test' && v.channel === 'test');
});

test('the QR code is made in the page and decodes back to the verification link, at several sizes', async () => {
  const w = await makeWorld();
  const r = pay(w, 'A2');
  for (const base of ['https://victor-wambua.github.io/ushuru/', 'http://localhost:4413/']) {
    const url = `${base}#/verify/${r.code}`;
    for (const scale of [4, 6, 10]) {
      const px = qrPixels(qrMatrix(url), scale);
      const decoded = jsQR(px.data, px.width, px.height);
      assert.ok(decoded, `scale ${scale} decodes`);
      assert.equal(decoded.data, url);
    }
  }
  assert.match(qrPath(qrMatrix('x')), /^M\d+ \d+h\d+v1h-\d+z/);
});

test('property: any receipt code survives a trip through a QR code', () => {
  fc.assert(
    fc.property(
      fc.stringMatching(/^[A-Z]{3}$/),
      fc.integer({ min: 1, max: 999_999 }),
      fc.stringMatching(/^[0-9A-HJKMNP-TV-Z]{8}$/),
      (s, n, m) => {
        const url = `https://victor-wambua.github.io/ushuru/#/verify/${formatCode(s, n, m)}`;
        const px = qrPixels(qrMatrix(url), 5);
        assert.equal(jsQR(px.data, px.width, px.height)?.data, url);
      },
    ),
    { numRuns: 40 },
  );
});

test('a receipt is found by id for staff and for the person who just paid', async () => {
  const w = await makeWorld();
  const r = pay(w, 'A1');
  assert.equal(receiptById(w.db, r.receiptId)?.receiptNo, r.receiptNo);
  assert.equal(receiptById(w.db, 9999), null);
});
