import type { RoundView } from '../../../server/domain/rounds.ts';
import { api } from '../lib/api.ts';
import { announce } from '../lib/announce.ts';
import { buildForm, dataTable, kv, notice, pageHead, sectionTitle } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatDateTime, formatKes } from '../lib/format.ts';
import { refresh, type RenderResult } from '../lib/router.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings.ts';

const E = S.eod;
const money = (n: number, count: number) =>
  h('span', { class: 'nowrap' }, `${formatKes(n)} (${count})`);

export async function endOfDayPage(): Promise<RenderResult> {
  const market = current()?.markets[0];
  if (!market) throw new Error('No market is assigned to you yet.');
  const view = await api.get<RoundView>(`/api/round?market=${market.id}`);
  const s = view.summary;
  const unpaid = view.stalls.filter((x) => x.state === 'unpaid' || x.state === 'pending');
  const form =
    view.status === 'acknowledged'
      ? notice('ok', null, E.signed(view.acknowledgedAt ? formatDateTime(view.acknowledgedAt) : ''))
      : s.waitingPrompts > 0
        ? notice('warn', null, E.waiting(s.waitingPrompts))
        : buildForm({
            name: 'Sign off',
            submitLabel: E.sign,
            fields: [{ name: 'ack', label: E.ack, kind: 'checkbox', required: true }],
            onSubmit: async (_v, key) => {
              await api.post('/api/round/acknowledge', { market: market.id }, key);
              announce('Signed off.');
              refresh();
            },
          }).el;
  const node = h(
    'div',
    { class: 'stack' },
    pageHead(E.title, E.lead),
    kv([
      [E.cash, money(s.cash.amountKes, s.cash.count)],
      [E.prompt, money(s.prompt.amountKes, s.prompt.count)],
      [E.credit, money(s.credit.amountKes, s.credit.count)],
      [E.held, money(s.held.amountKes, s.held.count)],
      [
        E.unpaid,
        h(
          'span',
          null,
          `${s.unpaid.count}, worth `,
          h('span', { class: 'nowrap' }, formatKes(s.unpaid.feeKes)),
        ),
      ],
      [E.toBank, h('strong', { class: 'nowrap' }, formatKes(s.cashToBankKes))],
    ]),
    form,
    h(
      'section',
      { class: 'stack-s' },
      sectionTitle(E.unpaidList),
      dataTable({
        caption: E.unpaidList,
        hideCaption: true,
        compact: true,
        empty: notice('ok', null, 'Every stall is paid.'),
        rows: unpaid,
        columns: [
          { label: 'Stall', rowHeader: true, cell: (r) => h('span', { class: 'mono' }, r.no) },
          { label: 'Trader', cell: (r) => r.trader ?? '—' },
          { label: 'Fee', num: true, cell: (r) => formatKes(r.feeKes) },
        ],
      }),
    ),
  );
  return { title: E.title, node };
}
