import type { DayFigures } from '../../../server/domain/reports.ts';
import { api } from '../lib/api.ts';
import { button, dataTable, kv, notice, pageHead, sectionTitle } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatDate, formatDateTime, formatKes } from '../lib/format.ts';
import type { RenderResult } from '../lib/router.ts';
import { S } from '../strings.ts';

const R = S.report;
const k = (n: number) => h('span', { class: 'nowrap' }, formatKes(n));

interface Report<T> {
  snapshot: T;
  closedAt: number;
  closedBy: string | null;
  overrideNote: string;
}
interface DaySnapshot {
  figures: DayFigures;
  exceptionsOpen: number;
}
interface MonthSnapshot {
  period: string;
  expectedKes: number;
  collectedKes: number;
  refundsKes: number;
  netKes: number;
  days: { date: string; expectedKes: number; netKes: number }[];
}

const signLine = () =>
  h('div', { class: 'sign-line' }, h('p', null, R.signOff), h('p', { class: 'muted' }, R.signLine));

export async function dayReportPage(marketId: number, date: string): Promise<RenderResult> {
  const r = await api.get<Report<DaySnapshot>>(`/api/reports/day/${date}?market=${marketId}`);
  const f = r.snapshot.figures;
  const node = h(
    'article',
    { class: 'stack report' },
    pageHead(
      `${R.title('day')}: ${formatDate(date)}`,
      R.frozen,
      button(S.common.print, { onclick: () => window.print() }),
    ),
    h('p', null, R.closedBy(r.closedBy ?? 'the system', formatDateTime(r.closedAt))),
    r.overrideNote ? notice('warn', null, `${R.override} ${r.overrideNote}`) : null,
    kv([
      [S.dashboard.expected, k(f.expectedKes)],
      [S.dashboard.collected, k(f.collectedKes)],
      [S.dashboard.refunds, k(f.refundsKes)],
      [S.dashboard.rate, `${f.ratePercent}%`],
      ['M-Pesa', k(f.byChannel.prompt)],
      ['Cash', k(f.byChannel.cash)],
      ['Paid from credit', k(f.byChannel.credit)],
      [
        'Stalls chargeable / paid / unpaid',
        `${f.counts.chargeable} / ${f.counts.paid} / ${f.counts.unpaid}`,
      ],
      ['Items open for a person when closed', String(r.snapshot.exceptionsOpen)],
    ]),
    sectionTitle(S.dashboard.byCollector),
    dataTable({
      caption: S.dashboard.byCollector,
      hideCaption: true,
      compact: true,
      empty: h('p', null, S.dashboard.none),
      rows: f.byCollector,
      columns: [
        { label: 'Collector', rowHeader: true, cell: (c) => c.name },
        { label: 'Cash', num: true, cell: (c) => formatKes(c.cashKes) },
        { label: 'M-Pesa', num: true, cell: (c) => formatKes(c.promptKes + c.creditKes) },
        { label: 'Total', num: true, cell: (c) => formatKes(c.totalKes) },
      ],
    }),
    sectionTitle(S.dashboard.bySection),
    dataTable({
      caption: S.dashboard.bySection,
      hideCaption: true,
      compact: true,
      rows: f.sections,
      columns: [
        { label: 'Section', rowHeader: true, cell: (s) => `${s.code}: ${s.name}` },
        { label: 'Expected', num: true, cell: (s) => formatKes(s.expectedKes) },
        { label: 'Collected', num: true, cell: (s) => formatKes(s.collectedKes) },
        { label: 'Unpaid', num: true, cell: (s) => String(s.unpaidStallDays) },
      ],
    }),
    sectionTitle(`${S.dashboard.unpaidList} (${f.unpaid.length})`),
    dataTable({
      caption: S.dashboard.unpaidList,
      hideCaption: true,
      compact: true,
      empty: h('p', null, S.dashboard.none),
      rows: f.unpaid,
      columns: [
        { label: 'Stall', rowHeader: true, cell: (s) => h('span', { class: 'mono' }, s.no) },
        { label: 'Section', cell: (s) => s.section },
        { label: 'Fee', num: true, cell: (s) => formatKes(s.feeKes) },
      ],
    }),
    signLine(),
  );
  return { title: R.title('day'), node };
}

export async function monthReportPage(marketId: number, period: string): Promise<RenderResult> {
  const r = await api.get<Report<MonthSnapshot>>(`/api/reports/month/${period}?market=${marketId}`);
  const s = r.snapshot;
  const node = h(
    'article',
    { class: 'stack report' },
    pageHead(
      `${R.title('month')}: ${period}`,
      R.frozen,
      button(S.common.print, { onclick: () => window.print() }),
    ),
    h('p', null, R.closedBy(r.closedBy ?? 'the system', formatDateTime(r.closedAt))),
    kv([
      [S.dashboard.expected, k(s.expectedKes)],
      [S.dashboard.collected, k(s.collectedKes)],
      [S.dashboard.refunds, k(s.refundsKes)],
      ['Net collected', k(s.netKes)],
    ]),
    dataTable({
      caption: S.dashboard.days,
      compact: true,
      rows: s.days,
      columns: [
        { label: 'Day', rowHeader: true, cell: (d) => formatDate(d.date) },
        { label: 'Expected', num: true, cell: (d) => formatKes(d.expectedKes) },
        { label: 'Collected', num: true, cell: (d) => formatKes(d.netKes) },
      ],
    }),
    signLine(),
  );
  return { title: R.title('month'), node };
}
