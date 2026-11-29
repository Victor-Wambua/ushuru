import type { VerifyView } from '../../../server/domain/receipts.ts';
import { kv, notice } from './components.ts';
import { h } from './dom.ts';
import { formatDate, formatDateTime, formatKes } from './format.ts';
import { qrSvg } from './qrView.ts';
import { S } from '../strings.ts';

const V = S.verify;

/** One line for the covered days: a single date, or a first and last date. */
export const coverText = (from: string, to: string): string =>
  from === to ? formatDate(from) : `${formatDate(from)} to ${formatDate(to)}`;

export function statusNotice(r: VerifyView): HTMLElement {
  if (r.status === 'valid') return notice('ok', V.genuine);
  if (r.status === 'refunded') return notice('warn', V.refunded);
  if (r.status === 'moved')
    return notice(
      'warn',
      V.moved,
      h('p', null, r.movedToReceiptNo ? V.movedTo(r.movedToReceiptNo) : ''),
    );
  return notice('info', V.sandbox);
}

/**
 * The receipt as a printable sheet: what it was for, the code and a QR code that opens the check page. It names no
 * person. A printed copy checks out exactly like the screen, because the check is on the code, not on the paper.
 */
export function receiptSheet(r: VerifyView): HTMLElement {
  return h(
    'article',
    { class: 'sheet receipt', 'aria-label': `${V.number} ${r.receiptNo}` },
    h(
      'header',
      { class: 'sheet-head' },
      h(
        'div',
        null,
        h('p', { class: 'sheet-shop' }, r.market),
        h('p', { class: 'muted' }, `${r.marketCode} · Mfano County (invented)`),
      ),
      h('p', { class: 'sheet-stamp' }, r.status === 'sandbox_test' ? 'Sandbox test' : r.kindLabel),
    ),
    h(
      'div',
      { class: 'receipt-body' },
      kv([
        [V.number, h('span', { class: 'mono' }, r.receiptNo)],
        [V.for, `${r.stallNo}, ${r.section} (${r.stallType})`],
        [V.kind, r.kindLabel],
        [V.covers, coverText(r.coversFrom, r.coversTo)],
        [V.amount, h('strong', { class: 'nowrap' }, formatKes(r.amountKes))],
        [V.paidBy, V.channels[r.channel] ?? r.channel],
        [V.issued, formatDateTime(r.issuedAt)],
      ]),
      h(
        'div',
        { class: 'receipt-code' },
        qrSvg(r.code),
        h('p', { class: 'muted' }, 'Receipt code'),
        h('p', { class: 'code mono', 'data-testid': 'receipt-code' }, r.code),
      ),
    ),
    r.correctsReceiptNo ? h('p', { class: 'muted' }, V.corrects(r.correctsReceiptNo)) : null,
    h('p', { class: 'muted' }, V.noPersonal),
  );
}
