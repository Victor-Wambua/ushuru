import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatAmount, formatKes, parseKes, roundDiv } from '../shared/money.ts';
import {
  addMonths,
  addMonthsClamped,
  daysInMonth,
  formatDate,
  formatDateLong,
  formatDateTime,
  formatPeriod,
  lastOfPeriod,
  startOfWeek,
  weekdayIndex,
} from '../shared/time.ts';
import { HttpError } from '../server/lib/errors.ts';
import {
  asObject,
  bool,
  date,
  id,
  int,
  kes,
  oneOf,
  only,
  period,
  str,
} from '../server/lib/validate.ts';

const refuses = (fn: () => unknown, field?: string) =>
  assert.throws(fn, (e) => e instanceof HttpError && (field === undefined || e.field === field));

test('a body must be a JSON object, with only the fields we expect', () => {
  assert.deepEqual(asObject({ a: 1 }), { a: 1 });
  for (const bad of [null, [], 'x', 3, undefined]) refuses(() => asObject(bad));
  only({ a: 1 }, ['a', 'b']);
  refuses(() => only({ a: 1, extra: 2 }, ['a']), 'extra');
});

test('text is trimmed, bounded and free of control characters', () => {
  assert.equal(str({ n: '  Amina  ' }, 'n'), 'Amina');
  assert.equal(str({}, 'n', { optional: true }), '');
  refuses(() => str({}, 'n'), 'n');
  refuses(() => str({ n: null }, 'n'), 'n');
  refuses(() => str({ n: 5 }, 'n'), 'n');
  refuses(() => str({ n: '   ' }, 'n'));
  refuses(() => str({ n: 'ab' }, 'n', { min: 3 }));
  refuses(() => str({ n: 'a' }, 'n', { min: 2 }));
  refuses(() => str({ n: 'x'.repeat(201) }, 'n'));
  refuses(() => str({ n: 'abcdef' }, 'n', { max: 5 }));
  refuses(() => str({ n: 'a\u0007b' }, 'n'));
  assert.equal(str({ n: 'a\nb' }, 'n'), 'a\nb');
});

test('choices, amounts, whole numbers, dates, months, ids and flags are checked', () => {
  assert.equal(oneOf({ r: 'cash' }, 'r', ['cash', 'prompt']), 'cash');
  refuses(() => oneOf({ r: 'cheque' }, 'r', ['cash', 'prompt']), 'r');
  refuses(() => oneOf({}, 'r', ['cash']));

  assert.equal(kes({ a: 60 }, 'a'), 60);
  refuses(() => kes({ a: 60.5 }, 'a'));
  refuses(() => kes({ a: '60' }, 'a'));
  refuses(() => kes({ a: 0 }, 'a'));
  refuses(() => kes({ a: -5 }, 'a'));
  refuses(() => kes({ a: 20_000_000 }, 'a'));
  refuses(() => kes({ a: 500 }, 'a', { max: 100 }));
  refuses(() => kes({ a: 5 }, 'a', { min: 10 }));
  assert.equal(kes({ a: 100 }, 'a', { max: 100 }), 100);

  assert.equal(int({ n: 3 }, 'n', 1, 5), 3);
  refuses(() => int({ n: 6 }, 'n', 1, 5));
  refuses(() => int({ n: 1.5 }, 'n', 1, 5));
  refuses(() => int({ n: '3' }, 'n', 1, 5));

  assert.equal(date({ d: '2026-11-28' }, 'd'), '2026-11-28');
  assert.equal(date({ d: '' }, 'd', { optional: true }), null);
  assert.equal(date({}, 'd', { optional: true }), null);
  refuses(() => date({ d: '2026-02-30' }, 'd'));
  refuses(() => date({}, 'd'));

  assert.equal(period({ p: '2026-11' }, 'p'), '2026-11');
  refuses(() => period({ p: '2026-13' }, 'p'));

  assert.equal(id('42'), 42);
  assert.equal(id(7), 7);
  for (const bad of ['0', '-1', 'abc', '1234567890123', 1.5, 0, null, undefined])
    refuses(() => id(bad));

  assert.equal(bool({ b: false }, 'b'), false);
  refuses(() => bool({ b: 'true' }, 'b'));
});

test('amounts read the way people type them, and never cents or negatives', () => {
  assert.equal(parseKes('8000'), 8000);
  assert.equal(parseKes(' KES 8,000 '), 8000);
  assert.equal(parseKes('Ksh. 1 250'), 1250);
  assert.equal(parseKes('kshs60'), 60);
  for (const bad of ['', '12.50', '-5', 'abc', '1234567890', '99999999'])
    assert.equal(parseKes(bad), null);
  assert.equal(formatKes(1250), 'KES 1,250');
  assert.equal(formatKes(-500), '-KES 500');
  assert.equal(formatAmount(12345), '12,345');
  assert.equal(roundDiv(5, 2), 3);
  assert.equal(roundDiv(4, 3), 1);
  for (const [n, d] of [
    [-1, 2],
    [1, 0],
    [1.5, 2],
    [1, 0.5],
  ] as const)
    assert.throws(() => roundDiv(n, d), RangeError);
});

test('Nairobi calendar helpers handle month ends, weeks and leap years', () => {
  assert.equal(daysInMonth('2028-02'), 29);
  assert.equal(daysInMonth('2026-02'), 28);
  assert.throws(() => daysInMonth('2026-13'), RangeError);
  assert.equal(lastOfPeriod('2026-11'), '2026-11-30');
  assert.equal(addMonths('2026-11', 2), '2027-01');
  assert.equal(addMonths('2026-01', -1), '2025-12');
  assert.equal(addMonthsClamped('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonthsClamped('2026-03-15', -1), '2026-02-15');
  assert.equal(weekdayIndex('2026-11-30'), 0);
  assert.equal(startOfWeek('2026-12-03'), '2026-11-30');
  assert.equal(formatDate('2026-11-28'), '28 Nov 2026');
  assert.equal(formatDateLong('2026-11-28'), 'Sat 28 Nov 2026');
  assert.equal(formatPeriod('2026-11'), 'November 2026');
  assert.match(formatDateTime(Date.UTC(2026, 10, 28, 11, 32)), /28 Nov 2026.*14:32 EAT/);
});
