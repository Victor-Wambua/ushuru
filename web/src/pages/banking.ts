import type {
  BankingRow,
  CashAwaiting,
  CashRow,
  VarianceRow,
} from '../../../server/domain/banking.ts';
import { parseKes } from '../../../shared/money.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import {
  buildForm,
  button,
  dataTable,
  notice,
  openDialog,
  pageHead,
  sectionTitle,
} from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatDate, formatDateTime, formatKes } from '../lib/format.ts';
import { refresh, type RenderResult } from '../lib/router.ts';
import { allowed, current } from '../lib/session.ts';
import { S } from '../strings.ts';

const B = S.banking;

interface BankingData {
  awaiting: CashAwaiting | CashRow[];
  history: BankingRow[];
  variances: VarianceRow[];
}

function recordDialog(marketId: number, row: CashRow): void {
  openDialog(B.record, (close) => {
    const diff = h('p', { class: 'hint', role: 'status' }, B.exact);
    const form = buildForm({
      name: 'Record banking',
      submitLabel: B.record,
      fields: [
        {
          name: 'banked',
          label: `${B.banked} (KES)`,
          kind: 'kes',
          required: true,
          value: row.outstandingKes,
          min: 0,
          max: 10_000_000,
          hint: `${row.collectorName} took ${formatKes(row.outstandingKes)} on ${formatDate(row.forDate)}.`,
          enterkeyhint: 'next',
        },
        {
          name: 'slip',
          label: B.slip,
          required: true,
          hint: B.slipHint,
          maxlength: 30,
          enterkeyhint: 'next',
        },
        { name: 'reason', label: B.reason, kind: 'textarea', maxlength: 300, hint: B.reasonHint },
      ],
      onSubmit: async (v, key) => {
        await api.post(
          '/api/banking',
          {
            market: marketId,
            collectorId: row.collectorId,
            forDate: row.forDate,
            bankedKes: parseKes(v.banked as string) as number,
            slipRef: v.slip,
            reason: v.reason,
          },
          key,
        );
        close();
        toast(B.done);
        refresh();
      },
      extra: diff,
    });
    const banked = form.field('banked').input;
    banked.addEventListener('input', () => {
      const n = parseKes(banked.value);
      if (n === null) return;
      const v = row.outstandingKes - n;
      diff.textContent = v === 0 ? B.exact : v > 0 ? B.short(formatKes(v)) : B.over(formatKes(-v));
    });
    return [h('p', { class: 'muted' }, B.lead), form.el];
  });
}

export async function bankingPage(): Promise<RenderResult> {
  const me = current();
  const market = me?.markets[0];
  if (!me || !market) throw new Error('No market is assigned to you yet.');
  const marketId = Number(
    new URLSearchParams(location.hash.split('?')[1] ?? '').get('market') ?? market.id,
  );
  const data = await api.get<BankingData>(`/api/banking?market=${marketId}`);
  const rows = Array.isArray(data.awaiting) ? data.awaiting : data.awaiting.rows;
  const total = rows.reduce((a, r) => a + r.outstandingKes, 0);
  const canRecord = allowed('banking.record');

  const node = h(
    'div',
    { class: 'stack' },
    pageHead(
      B.title,
      me.user.role === 'collector'
        ? 'These are the days whose cash you still hold. Hand it to your supervisor with the bank slip.'
        : B.lead,
    ),
    me.markets.length > 1
      ? h(
          'div',
          { class: 'field no-print' },
          h('label', { for: 'bm' }, S.common.market),
          h(
            'select',
            {
              id: 'bm',
              onchange: (e: Event) => {
                location.hash = `#/banking?market=${(e.target as HTMLSelectElement).value}`;
              },
            },
            ...me.markets.map((m) =>
              h('option', { value: m.id, selected: m.id === marketId }, m.name),
            ),
          ),
        )
      : null,
    h(
      'section',
      { class: 'stack-s' },
      sectionTitle(`${me.user.role === 'collector' ? B.mine : B.awaiting}: ${formatKes(total)}`),
      dataTable({
        caption: B.awaiting,
        hideCaption: true,
        empty: notice('ok', null, B.none),
        rows,
        columns: [
          { label: B.collector, rowHeader: true, cell: (r) => r.collectorName },
          { label: B.forDate, cell: (r) => formatDate(r.forDate) },
          { label: B.expected, num: true, cell: (r) => formatKes(r.collectedKes) },
          {
            label: 'Waiting',
            num: true,
            cell: (r) => h('strong', null, formatKes(r.outstandingKes)),
          },
          ...(canRecord
            ? [
                {
                  label: 'Action',
                  cell: (r: CashRow) =>
                    button(B.record, {
                      small: true,
                      ariaLabel: `${B.record}: ${r.collectorName}, ${formatDate(r.forDate)}`,
                      onclick: () => recordDialog(marketId, r),
                    }),
                },
              ]
            : []),
        ],
      }),
    ),
    h(
      'section',
      { class: 'stack-s' },
      sectionTitle(B.history),
      dataTable({
        caption: B.history,
        hideCaption: true,
        empty: h('p', { class: 'muted' }, S.dashboard.none),
        rows: data.history,
        wide: true,
        columns: [
          { label: B.forDate, rowHeader: true, cell: (r) => formatDate(r.forDate) },
          { label: B.collector, cell: (r) => r.collectorName },
          { label: B.expected, num: true, cell: (r) => formatKes(r.expectedKes) },
          { label: B.banked, num: true, cell: (r) => formatKes(r.bankedKes) },
          {
            label: B.variance,
            cell: (r) =>
              r.varianceKes === 0
                ? B.exact
                : r.varianceKes > 0
                  ? B.short(formatKes(r.varianceKes))
                  : B.over(formatKes(-r.varianceKes)),
          },
          { label: B.slip, cell: (r) => h('span', { class: 'mono' }, r.slipRef) },
          { label: 'Reason', cell: (r) => r.reason || '—' },
          {
            label: 'Recorded',
            cell: (r) =>
              `${formatDateTime(r.recordedAt)}${r.recordedBy ? `, ${r.recordedBy}` : ''}`,
          },
        ],
      }),
    ),
  );
  return { title: B.title, node };
}
